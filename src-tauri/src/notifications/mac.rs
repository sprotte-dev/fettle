use std::{path::Path, sync::Mutex};

use block2::{DynBlock, RcBlock};
use objc2::{
    DefinedClass, MainThreadOnly, define_class, msg_send,
    rc::Retained,
    runtime::{Bool, NSObject, ProtocolObject},
};
use objc2_foundation::{MainThreadMarker, NSArray, NSBundle, NSError, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use tauri::{AppHandle, Manager};

use super::{Click, Notification, open};

/// What macOS is being asked, because it turns down a second question while the first is open.
static QUESTION: Mutex<Question> = Mutex::new(Question {
    is_open: false,
    waiting: Vec::new(),
});

struct Question {
    is_open: bool,
    /// The notifications to show after a yes, with their account.
    waiting: Vec<(String, Notification)>,
}

pub fn show(_app: &AppHandle, account: &str, notifications: Vec<Notification>) {
    ask(notifications
        .into_iter()
        .map(|notification| (account.to_owned(), notification)));
}

/// Shows the notifications if the user allows it. macOS asks them only the first time.
fn ask(notifications: impl Iterator<Item = (String, Notification)>) {
    let Some(center) = center() else { return };
    {
        let mut question = QUESTION.lock().expect("nothing panics with it");
        question.waiting.extend(notifications);
        if std::mem::replace(&mut question.is_open, true) {
            return;
        }
    }
    let options = UNAuthorizationOptions::Alert
        | UNAuthorizationOptions::Sound
        | UNAuthorizationOptions::Badge;
    let answered = RcBlock::new(|is_allowed: Bool, _: *mut NSError| {
        let waiting = {
            let mut question = QUESTION.lock().expect("nothing panics with it");
            question.is_open = false;
            std::mem::take(&mut question.waiting)
        };
        if !is_allowed.as_bool() {
            return;
        }
        let center = UNUserNotificationCenter::currentNotificationCenter();
        for (account, notification) in &waiting {
            center.addNotificationRequest_withCompletionHandler(
                &request(account, notification),
                None,
            );
        }
    });
    center.requestAuthorizationWithOptions_completionHandler(options, &answered);
}

fn request(account: &str, notification: &Notification) -> Retained<UNNotificationRequest> {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(&notification.title));
    content.setSubtitle(&NSString::from_str(&notification.subtitle));
    content.setBody(&NSString::from_str(&notification.text));
    let click = Click {
        account: account.to_owned(),
        issue_id: notification.issue_id.clone(),
        // It would keep macOS from grouping those of the same issue.
        comment_id: None,
    };
    let thread = serde_json::to_string(&click).expect("account and issue IDs are strings");
    content.setThreadIdentifier(&NSString::from_str(&thread));
    let comment_id = notification.comment_id.as_deref().map(NSString::from_str);
    content.setTargetContentIdentifier(comment_id.as_deref());
    content.setSound(Some(&UNNotificationSound::defaultSound()));
    let id = NSString::from_str(&format!("{account}/{}", notification.id));
    UNNotificationRequest::requestWithIdentifier_content_trigger(&id, &content, None)
}

/// The user has read these events in Fettle.
pub fn remove(account: &str, event_ids: &[String]) {
    QUESTION
        .lock()
        .expect("nothing panics with it")
        .waiting
        .retain(|(owner, notification)| owner != account || !event_ids.contains(&notification.id));
    if let Some(center) = center() {
        let ids: Vec<_> = event_ids
            .iter()
            .map(|id| NSString::from_str(&format!("{account}/{id}")))
            .collect();
        center.removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(&ids));
    }
}

/// They belong to an account that the user has left.
pub fn remove_all() {
    QUESTION
        .lock()
        .expect("nothing panics with it")
        .waiting
        .clear();
    if let Some(center) = center() {
        center.removeAllDeliveredNotifications();
    }
}

/// On the Dock icon. macOS hides the number until the user has allowed notifications.
pub fn set_badge(app: &AppHandle, count: i64) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_badge_count(Some(count).filter(|count| *count > 0));
    }
    if count > 0 {
        ask(std::iter::empty());
    }
}

/// `None` for a program that is not an app, such as every version in development. macOS would end it.
fn center() -> Option<Retained<UNUserNotificationCenter>> {
    let path = NSBundle::mainBundle().bundlePath().to_string();
    let is_app = Path::new(&path).extension().is_some_and(|end| end == "app");
    is_app.then(UNUserNotificationCenter::currentNotificationCenter)
}

define_class!(
    // SAFETY: NSObject has no requirements for its subclasses.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = AppHandle]
    struct Delegate;

    // SAFETY: The protocol has no requirements.
    unsafe impl NSObjectProtocol for Delegate {}

    // SAFETY: The methods have the signatures that the protocol asks for.
    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn clicked(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            let content = response.notification().request().content();
            let thread = content.threadIdentifier().to_string();
            // Older notifications have only an issue ID, which can refer to another site.
            if let Ok(click) = serde_json::from_str::<Click>(&thread) {
                let comment_id = content.targetContentIdentifier().map(|id| id.to_string());
                open(
                    self.ivars(),
                    Click {
                        comment_id,
                        ..click
                    },
                );
            }
            done.call(());
        }

        /// macOS only asks while Fettle is the active app, which it still is after closing its
        /// window.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn arrived(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            let window = self.ivars().get_webview_window("main");
            let is_focused = window.is_some_and(|window| window.is_focused().unwrap_or_default());
            done.call((if is_focused {
                UNNotificationPresentationOptions::empty()
            } else {
                UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Sound
            },));
        }
    }
);

/// Has to run while the app starts, because a click can also be what starts it.
pub fn listen(app: &AppHandle) {
    let Some(center) = center() else { return };
    let main_thread = MainThreadMarker::new().expect("apps start on the main thread");
    let delegate = Delegate::alloc(main_thread).set_ivars(app.clone());
    // SAFETY: `init` of NSObject takes nothing and returns the object.
    let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // The center does not keep it alive.
    std::mem::forget(delegate);
}
