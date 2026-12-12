"use client";

import { useEffect, useRef, useState } from "react";
import { restaurant } from "@/data/restaurant";
import { linkChatPush } from "@/lib/chat-client";
import { formatStamp } from "@/lib/intl";
import { markAllRead, useNotices } from "@/lib/notifications";
import { disablePush, enablePush, readPushStatus, updatePushLanguage, type PushStatus } from "@/lib/push-client";
import { useApp } from "./AppContext";
import { BellIcon, CheckIcon, CloseIcon } from "./icons";
import styles from "./NotificationCenter.module.css";

/**
 * Bell on the Home header (just before the language picker): the number of
 * unread notices, and a panel with this device's notices ("Your order has been
 * accepted"). Closing the panel marks what was shown as read; read/unread is
 * kept on the device for 10 days.
 */
export function NotificationBell() {
  const { t, lang } = useApp();
  const { notices, unread } = useNotices();
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const hide = () => {
    markAllRead();
    setOpen(false);
  };

  // Mirror `open` onto the native <dialog>.
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);

  // Escape closes through `hide`, so what was shown is marked read.
  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    const onCancel = (e: Event) => {
      e.preventDefault();
      markAllRead();
      setOpen(false);
    };
    el.addEventListener("cancel", onCancel);
    return () => el.removeEventListener("cancel", onCancel);
  }, []);

  // The (closed, invisible) panel comes first, so the bell sits right before the language picker.
  return (
    <>
      <dialog
        ref={dialogRef}
        className={styles.sheet}
        aria-labelledby="inbox-title"
        onClick={(e) => {
          if (e.target === e.currentTarget) hide(); // tap on the backdrop
        }}
      >
        {open && (
          <div className={styles.panel}>
            <header className={styles.head}>
              <h2 id="inbox-title" className={styles.title}>
                {t.inbox.title}
              </h2>
              <button type="button" className={styles.close} aria-label={t.inbox.close} onClick={hide}>
                <CloseIcon size={22} />
              </button>
            </header>
            {notices.length === 0 ? (
              <p className={styles.empty}>{t.inbox.empty}</p>
            ) : (
              <ul className={styles.list}>
                {notices.map((n) => (
                  <li key={n.id} className={styles.item} data-unread={!n.read || undefined}>
                    <span className={styles.itemIcon} aria-hidden="true">
                      <CheckIcon size={18} />
                    </span>
                    <span className={styles.itemText}>
                      <span className={styles.itemTitle}>{t.inbox.accepted}</span>
                      <span className={styles.itemMeta}>
                        {t.inbox.meta(n.number, n.table)} · {formatStamp(n.createdAt, lang, restaurant.timeZone)}
                      </span>
                    </span>
                    {!n.read && <span className={styles.dot} aria-hidden="true" />}
                  </li>
                ))}
              </ul>
            )}
            <PushOptIn />
          </div>
        )}
      </dialog>
      <button
        type="button"
        className={styles.bell}
        aria-label={t.inbox.open(unread)}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <BellIcon size={18} />
        {unread > 0 && (
          <span className={styles.badge} aria-hidden="true">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
    </>
  );
}

/** Web Push opt-in (moved here from the Info screen). Permission is requested only from the button tap. */
function PushOptIn() {
  const { t, lang } = useApp();
  const [push, setPush] = useState<{ status: PushStatus | "loading"; key: string | null }>({
    status: "loading",
    key: null,
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    readPushStatus()
      .then((result) => {
        if (!cancelled) setPush(result);
      })
      .catch(() => {
        if (!cancelled) setPush({ status: "unavailable", key: null });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Notifications can be sent per language: keep the server in sync when it changes.
  const subscribed = push.status === "on";
  useEffect(() => {
    if (subscribed) updatePushLanguage(lang).catch(() => {});
  }, [subscribed, lang]);

  if (push.status === "unavailable") return null; // not configured on the server

  const toggle = async () => {
    if (busy || !push.key) return;
    setBusy(true);
    setFailed(false);
    try {
      const status = push.status === "on" ? await disablePush() : await enablePush(push.key, lang);
      setPush((p) => ({ ...p, status }));
      if (status === "on") await linkChatPush(); // reply alerts for an existing conversation
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const note =
    push.status === "unsupported"
      ? t.notify.unsupported
      : push.status === "install"
        ? t.notify.install
        : push.status === "denied"
          ? t.notify.denied
          : null;
  const canToggle = push.status === "on" || push.status === "off" || push.status === "loading";

  return (
    <section className={styles.push} aria-labelledby="inbox-push">
      <h3 id="inbox-push" className={styles.pushTitle}>
        <BellIcon size={17} />
        {t.inbox.pushTitle}
      </h3>
      <p className={styles.text}>{t.notify.about}</p>
      {push.status === "on" && (
        <p className={styles.notifyOn}>
          <CheckIcon size={17} />
          {t.notify.on}
        </p>
      )}
      {note && <p className={styles.notifyNote}>{note}</p>}
      {canToggle && (
        <button
          type="button"
          className={push.status === "on" ? styles.secondaryBtn : styles.primaryBtn}
          onClick={toggle}
          disabled={busy || push.status === "loading"}
          aria-busy={busy || undefined}
        >
          <BellIcon size={18} />
          {busy || push.status === "loading" ? t.notify.working : push.status === "on" ? t.notify.disable : t.notify.enable}
        </button>
      )}
      {failed && (
        <p className={styles.error} role="alert">
          {t.notify.error}
        </p>
      )}
    </section>
  );
}
