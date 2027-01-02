import { useEffect } from "react";
import { onSession, readSession, type Session } from "../backend";
import { moveDay, toDay } from "../shared/dates";
import { announceLocal, useSaved } from "../shared/saved";

/** How many days before the end of a token Fettle asks for the next one. */
const NOTICE = 14;

/** Who is logged in. Missing until it is known. */
export function useSession() {
  const { value } = useSaved({
    key: "session",
    read: readSession,
    isAffected: ({ local }) => local === "session",
  });
  useEffect(() => {
    // Whatever account it is about, because this is how the window hears of a switch.
    const listening = onSession(() => announceLocal(null, "session"));
    // It may have changed unnoticed before.
    void listening.then(() => announceLocal(null, "session"));
    return () => {
      void listening.then((stop) => stop());
    };
  }, []);
  return value;
}

/** Whether only the user can make the sync work again, by logging in. */
export const needsLogin = ({ login, isRejected }: Session) =>
  login === "missing" || (login === "keychain" && isRejected);

/**
 * The last day of the token. After that day, the user was wrong about it or Jira refuses the login
 * anyway.
 */
export function lastDay({ login, isRejected, tokenExpires }: Session) {
  if (login !== "keychain" || isRejected || !tokenExpires) return undefined;
  return tokenExpires >= toDay(new Date()) ? tokenExpires : undefined;
}

/** Whether it is time for the next token. */
export function expiresSoon(session: Session) {
  const day = lastDay(session);
  return day !== undefined && day <= moveDay(toDay(new Date()), { days: NOTICE });
}
