import { useEffect } from "react";
import { onSession, readSession, type Session } from "../backend";
import { announceLocal, useSaved } from "../shared/saved";

/** Who is logged in. Missing until it is known. */
export function useSession() {
  const { value } = useSaved({
    key: "session",
    read: readSession,
    isAffected: ({ local }) => local === "session",
  });
  useEffect(() => {
    const listening = onSession(() => announceLocal("session"));
    // It may have changed unnoticed before.
    void listening.then(() => announceLocal("session"));
    return () => {
      void listening.then((stop) => stop());
    };
  }, []);
  return value;
}

/** Whether only the user can make the sync work again, by logging in. */
export const needsLogin = ({ login, isRejected }: Session) =>
  login === "missing" || (login === "keychain" && isRejected);
