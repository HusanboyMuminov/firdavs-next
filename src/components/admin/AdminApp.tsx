"use client";

import Image from "next/image";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { gallery as builtInGallery } from "@/data/gallery";
import { categories, dishById, dishes, type CategoryId, type Dish } from "@/data/menu";
import { mergeDish, type MenuEdit } from "@/data/menu-edits";
import { restaurant } from "@/data/restaurant";
import { LOCALE_COOKIE, isLocale, localeLabels, localeNames, locales, type Locale, type Localized } from "@/i18n/config";
import { ui, type UI } from "@/i18n/ui";
import { formatPrice } from "@/lib/format";
import { formatAgo, formatStamp } from "@/lib/intl";
import { imageLoader, isUploadedMedia } from "@/lib/media-url";
import { builtInDishes, reloadMenu, useLiveMenu } from "@/lib/menu-live";
import { orderTypeOf } from "@/lib/order-type";
import { ADMIN_PUSH, disablePush, enablePush, readPushStatus, updatePushLanguage, type PushStatus } from "@/lib/push-client";
import type { Stats } from "@/server/analytics";
import {
  ActivityIcon,
  ArrowIcon,
  BagIcon,
  BellIcon,
  CheckIcon,
  ClockIcon,
  GalleryIcon,
  HomeIcon,
  LogoutIcon,
  MenuIcon,
  MessageIcon,
  PhoneIcon,
  SendIcon,
  SettingsIcon,
  WifiIcon,
} from "../icons";
import { LanguagePicker } from "../LanguageSwitcher";
import { StarMark } from "../Ornament";
import { DailyChart, RankedBars } from "./AdminCharts";
import styles from "./AdminApp.module.css";

type AdminStats = Stats & { pushEnabled: boolean };
type Phase = "loading" | "unconfigured" | "login" | "dashboard" | "error";

const POLL_MS = 5_000;

/* ── Page visibility (polling pauses while the tab is hidden) ───────────── */
function subscribeVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}
const isVisible = () => document.visibilityState === "visible";

/* ── Labels ─────────────────────────────────────────────────────────────── */
const SCREEN_PATHS = ["/", "/menu", ...categories.map((c) => `/menu/${c.id}`), "/favorites", "/info"];

function screenLabel(path: string, t: UI, lang: Locale): string {
  if (path === "/") return t.nav.home;
  if (path === "/menu") return t.nav.menu;
  if (path === "/favorites") return t.nav.favorites;
  if (path === "/info") return t.nav.info;
  const category = categories.find((c) => path === `/menu/${c.id}`);
  return category ? `${t.nav.menu} · ${category.label[lang]}` : path;
}

function languageLabel(code: string): string {
  return isLocale(code) ? localeNames[code] : code;
}

async function postJson(url: string, body?: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function AdminApp({ initialLang }: { initialLang: Locale }) {
  const [lang, setLangState] = useState<Locale>(initialLang);
  const [phase, setPhase] = useState<Phase>("loading");
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const visible = useSyncExternalStore(subscribeVisibility, isVisible, () => true);
  const t = ui[lang];
  useLiveMenu(); // dish names, added dishes and stock list follow the admin's menu changes

  const setLang = (next: Locale) => {
    setLangState(next);
    document.documentElement.lang = next;
    const secure = window.location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax${secure}`;
    const { pathname } = window.location;
    const [, first, ...rest] = pathname.split("/");
    if (isLocale(first)) window.history.replaceState(window.history.state, "", `/${[next, ...rest].join("/")}`);
  };

  useEffect(() => {
    document.title = `${t.admin.title} · ${restaurant.name}`;
  }, [t]);

  // Who is this? (The session cookie is HttpOnly; only the server can tell.)
  useEffect(() => {
    let cancelled = false;
    fetch("/api/admin/session", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ configured: boolean; authenticated: boolean }>) : Promise.reject(r)))
      .then((s) => {
        if (!cancelled) setPhase(!s.configured ? "unconfigured" : s.authenticated ? "dashboard" : "login");
      })
      .catch(() => {
        if (!cancelled) setPhase("error");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Live statistics: poll while the dashboard is open and the tab is visible.
  useEffect(() => {
    if (phase !== "dashboard" || !visible) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const response = await fetch("/api/admin/stats", { cache: "no-store" });
        if (cancelled) return;
        if (response.status === 401) {
          setStats(null);
          setPhase("login"); // session expired
          return;
        }
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as AdminStats;
        if (cancelled) return;
        setStats(data);
        setLoadFailed(false);
      } catch {
        if (!cancelled) setLoadFailed(true);
      }
      if (!cancelled) timer = setTimeout(load, POLL_MS);
    };
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [phase, visible]);

  const signOut = async () => {
    await postJson("/api/admin/logout").catch(() => {});
    setStats(null);
    setPhase("login");
  };

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <a href={`/${lang}`} className={styles.brand} aria-label={t.admin.openMenu}>
            <StarMark size={26} />
            <span className={styles.brandText}>
              <span className={styles.brandName}>{restaurant.name}</span>
              <span className={styles.brandTitle}>{t.admin.title}</span>
            </span>
          </a>
          <div className={styles.headerActions}>
            <LanguagePicker lang={lang} onChange={setLang} label={t.changeLanguage} />
            {phase === "dashboard" && (
              <button type="button" className={styles.iconBtn} onClick={signOut} aria-label={t.admin.signOut} title={t.admin.signOut}>
                <LogoutIcon size={20} />
              </button>
            )}
          </div>
        </div>
      </header>

      <main className={`${styles.main} ${phase === "dashboard" ? styles.mainWide : ""}`}>
        {phase === "loading" && <div className={styles.loading} aria-busy="true" />}
        {phase === "error" && <Notice>{t.admin.loadError}</Notice>}
        {phase === "unconfigured" && <Notice>{t.admin.notConfigured}</Notice>}
        {phase === "login" && <LoginForm t={t} onSuccess={() => setPhase("dashboard")} onUnconfigured={() => setPhase("unconfigured")} />}
        {phase === "dashboard" &&
          (stats ? (
            <Dashboard stats={stats} lang={lang} t={t} live={visible} failed={loadFailed} />
          ) : loadFailed ? (
            <Notice>{t.admin.loadError}</Notice>
          ) : (
            <div className={styles.loading} aria-busy="true" />
          ))}
      </main>
    </div>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className={styles.notice} role="status">
      {children}
    </p>
  );
}

function LoginForm({ t, onSuccess, onUnconfigured }: { t: UI; onSuccess: () => void; onUnconfigured: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError(null);
    try {
      const response = await postJson("/api/admin/login", { password });
      if (response.ok) {
        setPassword("");
        onSuccess();
        return;
      }
      if (response.status === 503) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        if (body?.error === "not_configured") {
          onUnconfigured();
          return;
        }
      }
      setError(
        response.status === 401
          ? t.admin.wrongPassword
          : response.status === 429
            ? t.admin.tooMany
            : response.status === 403
              ? t.admin.deviceLimit
              : t.notify.error,
      );
    } catch {
      setError(t.notify.error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className={styles.login} onSubmit={submit}>
      <StarMark size={40} className={styles.loginStar} />
      <h1 className={styles.loginTitle}>{t.admin.title}</h1>
      <p className={styles.loginSub}>{t.admin.subtitle}</p>
      {/* Single shared admin account: lets password managers file the password under a name. */}
      <input type="text" name="username" autoComplete="username" value="admin" readOnly hidden />
      <label className={styles.field}>
        <span>{t.admin.password}</span>
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          required
          maxLength={200}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "login-error" : undefined}
        />
      </label>
      {error && (
        <p id="login-error" className={styles.formError} role="alert">
          {error}
        </p>
      )}
      <button type="submit" className={styles.primaryBtn} disabled={busy || !password}>
        {busy ? t.admin.signingIn : t.admin.signIn}
      </button>
    </form>
  );
}

function Card({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <section className={`${styles.card} ${wide ? styles.wide : ""}`}>
      <h2 className={styles.cardTitle}>{title}</h2>
      {children}
    </section>
  );
}

/* ── Sections (sidebar on desktop, a scrollable bar on phones) ──────────── */
type Section = "overview" | "orders" | "menu" | "messages" | "notifications" | "gallery" | "stats" | "settings";
const SECTIONS: { id: Section; Icon: (p: { size?: number }) => ReactNode }[] = [
  { id: "overview", Icon: HomeIcon },
  { id: "orders", Icon: BagIcon },
  { id: "menu", Icon: MenuIcon },
  { id: "messages", Icon: MessageIcon },
  { id: "notifications", Icon: BellIcon },
  { id: "gallery", Icon: GalleryIcon },
  { id: "stats", Icon: ActivityIcon },
  { id: "settings", Icon: SettingsIcon },
];
const isSection = (value: string): value is Section => SECTIONS.some((s) => s.id === value);

// The open section lives in the URL hash (#orders), so Back and reload keep it.
function subscribeHash(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}
const readHash = () => window.location.hash.slice(1);

function Dashboard({ stats, lang, t, live, failed }: { stats: AdminStats; lang: Locale; t: UI; live: boolean; failed: boolean }) {
  const formats = useMemo(
    () => ({
      number: new Intl.NumberFormat(lang),
      compact: new Intl.NumberFormat(lang, { notation: "compact", maximumFractionDigits: 1 }),
      percent: new Intl.NumberFormat(lang, { style: "percent", maximumFractionDigits: 0 }),
      time: new Intl.DateTimeFormat(lang, { timeStyle: "medium", timeZone: restaurant.timeZone }),
    }),
    [lang],
  );
  const figure = (n: number) => (n >= 10_000 ? formats.compact.format(n) : formats.number.format(n));
  const hash = useSyncExternalStore(subscribeHash, readHash, () => "");
  const section: Section = isSection(hash) ? hash : "overview";
  const [pending, setPending] = useState(0); // orders waiting to be accepted (from the Orders panel)
  const [unread, setUnread] = useState(0); // unread guest messages (from the Messages panel)

  // A new section starts at its top.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [section]);

  const tiles = [
    { label: t.admin.visitsToday, value: stats.visits.today },
    { label: t.admin.visits7d, value: stats.visits.week },
    { label: t.admin.visitsTotal, value: stats.visits.total },
    { label: t.admin.viewsToday, value: stats.views.today },
    { label: t.admin.views7d, value: stats.views.week },
    { label: t.admin.subscribersTile, value: stats.subscribers },
  ];
  const languageTotal = stats.languages.reduce((sum, l) => sum + l.n, 0);
  const badge: Partial<Record<Section, number>> = { orders: pending, messages: unread };
  const summary: Record<Exclude<Section, "overview">, { text: string; alert?: boolean } | null> = {
    orders: pending > 0 ? { text: t.admin.pending(pending), alert: true } : { text: t.admin.noPending },
    menu: { text: t.admin.dishesOnMenu(dishes.length) },
    messages: unread > 0 ? { text: t.admin.messages.unread(unread), alert: true } : { text: t.admin.noUnread },
    notifications: { text: t.admin.push.subscribers(stats.subscribers) },
    gallery: null,
    stats: { text: `${t.admin.visitsToday}: ${figure(stats.visits.today)}` },
    settings: null,
  };

  return (
    <div className={styles.shell}>
      <nav className={styles.sideNav} aria-label={t.admin.sectionsLabel}>
        {SECTIONS.map(({ id, Icon }) => (
          <a key={id} href={`#${id}`} className={styles.navItem} aria-current={section === id ? "page" : undefined}>
            <Icon size={19} />
            <span className={styles.navLabel}>{t.admin.sections[id]}</span>
            {(badge[id] ?? 0) > 0 && <span className={styles.navBadge}>{t.admin.messages.newBadge(badge[id]!)}</span>}
          </a>
        ))}
      </nav>

      <div className={styles.content}>
        <div className={styles.statusRow}>
          <h1 className={styles.sectionHeading}>{t.admin.sections[section]}</h1>
          <span className={styles.statusRight}>
            <span className={styles.live} data-live={live && !failed}>
              <span className={styles.liveDot} aria-hidden="true" />
              {live ? t.admin.live : t.admin.paused}
            </span>
            <span className={styles.updated}>{t.admin.updatedAt(formats.time.format(stats.generatedAt))}</span>
          </span>
        </div>
        {failed && <Notice>{t.admin.loadError}</Notice>}

        {/* Every section stays mounted (polling, alerts and drafts keep working); only one is shown. */}
        <div className={styles.dashboard} data-stale={failed || undefined} hidden={section !== "overview"}>
          <ul className={styles.sectionGrid} aria-label={t.admin.sectionsLabel}>
            {SECTIONS.filter((s) => s.id !== "overview").map(({ id, Icon }) => {
              const info = summary[id as Exclude<Section, "overview">];
              return (
                <li key={id}>
                  <a href={`#${id}`} className={styles.sectionCard} data-section={id}>
                    <span className={styles.sectionIcon}>
                      <Icon size={22} />
                    </span>
                    <span className={styles.sectionText}>
                      <span className={styles.sectionTitle}>{t.admin.sections[id]}</span>
                      <span className={styles.sectionHint}>{t.admin.sectionHints[id as keyof UI["admin"]["sectionHints"]]}</span>
                    </span>
                    {info && (
                      <span className={styles.sectionStat} data-alert={info.alert || undefined}>
                        {info.text}
                      </span>
                    )}
                    <ArrowIcon size={16} className={styles.sectionArrow} />
                  </a>
                </li>
              );
            })}
          </ul>

          <section className={`${styles.card} ${styles.hero}`} aria-live="polite">
            <div className={styles.heroHead}>
              <span className={styles.heroIcon}>
                <ActivityIcon size={20} />
              </span>
              <h2 className={styles.heroLabel}>{t.admin.activeNow}</h2>
            </div>
            <p className={styles.heroValue}>{figure(stats.activeNow)}</p>
            <p className={styles.heroHint}>{t.admin.activeHint(stats.activeTimeoutSeconds)}</p>
            <h3 className={styles.subhead}>{t.admin.whereNow}</h3>
            <RankedBars
              lang={lang}
              empty={t.admin.nobodyNow}
              rows={stats.activeByScreen.map((s) => ({ key: s.path, label: screenLabel(s.path, t, lang), value: s.n }))}
            />
          </section>

          <ul className={styles.tiles}>
            {tiles.map((tile) => (
              <li key={tile.label} className={styles.tile}>
                <span className={styles.tileLabel}>{tile.label}</span>
                <span className={styles.tileValue}>{figure(tile.value)}</span>
              </li>
            ))}
          </ul>

          <p className={styles.privacy}>{t.admin.privacy}</p>
          <a href={`/${lang}`} className={styles.menuLink}>
            {t.admin.openMenu}
            <ArrowIcon size={16} />
          </a>
        </div>

        <div className={styles.dashboard} hidden={section !== "orders"}>
          <OrdersPanel t={t} lang={lang} live={live} now={stats.generatedAt} onPending={setPending} />
          <TableHistoryCard t={t} lang={lang} live={live} />
        </div>

        <div className={styles.dashboard} hidden={section !== "menu"}>
          <MenuCard t={t} lang={lang} live={live} />
          <StockCard t={t} lang={lang} live={live} />
        </div>

        <div className={styles.dashboard} hidden={section !== "messages"}>
          <MessagesPanel t={t} lang={lang} live={live} now={stats.generatedAt} onUnread={setUnread} />
        </div>

        <div className={styles.dashboard} hidden={section !== "notifications"}>
          <PushComposer stats={stats} lang={lang} t={t} />
          <AlertsCard t={t} lang={lang} />
        </div>

        <div className={styles.dashboard} hidden={section !== "gallery"}>
          <GalleryCard t={t} />
        </div>

        <div className={styles.dashboard} data-stale={failed || undefined} hidden={section !== "stats"}>
          <Card title={t.admin.daily} wide>
            <DailyChart days={stats.daily} lang={lang} t={t} />
          </Card>

          <Card title={t.admin.topDishes}>
            <RankedBars
              lang={lang}
              empty={t.admin.noData}
              rows={stats.topDishes.map((d) => ({ key: d.dish, label: dishById.get(d.dish)?.name[lang] ?? d.dish, value: d.n }))}
            />
          </Card>

          <Card title={t.admin.languages}>
            <RankedBars
              lang={lang}
              empty={t.admin.noData}
              rows={stats.languages.map((l) => ({
                key: l.lang,
                label: languageLabel(l.lang),
                lang: isLocale(l.lang) ? l.lang : undefined,
                value: l.n,
                note: languageTotal ? formats.percent.format(l.n / languageTotal) : undefined,
              }))}
            />
          </Card>

          <Card title={t.admin.topScreens}>
            <RankedBars
              lang={lang}
              empty={t.admin.noData}
              rows={stats.topScreens.map((s) => ({ key: s.path, label: screenLabel(s.path, t, lang), value: s.n }))}
            />
          </Card>
        </div>

        <div className={styles.dashboard} hidden={section !== "settings"}>
          <NetworkCard t={t} />
          <DevicesCard t={t} lang={lang} now={stats.generatedAt} />
        </div>
      </div>
    </div>
  );
}

type ThreadSummary = {
  id: string;
  lang: string;
  lastBody: string;
  lastSender: "guest" | "admin";
  lastAt: number;
  total: number;
  unread: number;
};
type ThreadMessage = { id: number; sender: "guest" | "admin"; body: string; createdAt: number };

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return (await response.json()) as T;
}

/** Short, stable label for an anonymous conversation, e.g. "3FA2C1". */
const guestCode = (threadId: string) => threadId.slice(0, 6).toUpperCase();

/**
 * Private guest ↔ restaurant messages. Guests are anonymous; a conversation is
 * visible only to that guest and to the signed-in admin, who can reply.
 */
function MessagesPanel({
  t,
  lang,
  live,
  now,
  onUnread,
}: {
  t: UI;
  lang: Locale;
  live: boolean;
  now: number;
  onUnread?: (n: number) => void;
}) {
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const unreadCount = (threads ?? []).reduce((sum, thread) => sum + thread.unread, 0);
  useEffect(() => {
    onUnread?.(unreadCount);
  }, [unreadCount, onUnread]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  // Conversation list: refresh while the dashboard is visible.
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    const load = () =>
      getJson<{ threads: ThreadSummary[] }>("/api/admin/messages")
        .then((data) => {
          if (!cancelled) setThreads(data.threads);
        })
        .catch(() => {});
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [live]);

  // The open conversation: refresh while visible (this also marks it as read).
  useEffect(() => {
    if (!openId || !live) return;
    let cancelled = false;
    const load = () =>
      getJson<{ messages: ThreadMessage[] }>(`/api/admin/messages/${openId}`)
        .then((data) => {
          if (!cancelled) setMessages(data.messages);
        })
        .catch(() => {});
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [openId, live]);

  // Keep the newest message in view when one arrives.
  const count = messages.length;
  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [count, openId]);

  const openThread = (id: string) => {
    setMessages([]);
    setDraft("");
    setFailed(false);
    setOpenId(id);
    setThreads((list) => list?.map((th) => (th.id === id ? { ...th, unread: 0 } : th)) ?? list);
  };

  const reply = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = draft.trim();
    if (busy || !body || !openId) return;
    setBusy(true);
    setFailed(false);
    try {
      const response = await postJson(`/api/admin/messages/${openId}`, { body });
      if (!response.ok) throw new Error(String(response.status));
      setMessages(((await response.json()) as { messages: ThreadMessage[] }).messages);
      setDraft("");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const open = threads?.find((th) => th.id === openId);
  const totalUnread = threads?.reduce((sum, th) => sum + th.unread, 0) ?? 0;
  const langChip = (code: string) => (
    <span className={styles.langChip} title={languageLabel(code)}>
      {isLocale(code) ? localeLabels[code] : code}
    </span>
  );

  return (
    <section className={`${styles.card} ${styles.wide}`} aria-labelledby="admin-messages">
      <h2 id="admin-messages" className={styles.cardTitle}>
        <MessageIcon size={19} />
        {t.admin.messages.title}
        {totalUnread > 0 && <span className={styles.unreadPill}>{t.admin.messages.unread(totalUnread)}</span>}
      </h2>

      {openId === null ? (
        threads === null ? (
          <div className={styles.loadingSmall} aria-busy="true" />
        ) : threads.length === 0 ? (
          <p className={styles.muted}>{t.admin.messages.noThreads}</p>
        ) : (
          <ul className={styles.threadList}>
            {threads.map((th) => (
              <li key={th.id}>
                <button
                  type="button"
                  className={styles.threadRow}
                  data-unread={th.unread > 0 || undefined}
                  onClick={() => openThread(th.id)}
                >
                  <span className={styles.threadTop}>
                    <span className={styles.threadName}>{t.admin.messages.guest(guestCode(th.id))}</span>
                    {langChip(th.lang)}
                    <span className={styles.threadTime}>{formatAgo(Math.max(0, now - th.lastAt), lang)}</span>
                    {th.unread > 0 && (
                      <span className={styles.threadBadge} aria-label={t.admin.messages.unread(th.unread)}>
                        {t.admin.messages.newBadge(th.unread)}
                      </span>
                    )}
                  </span>
                  <span className={styles.threadPreview}>
                    {th.lastSender === "admin" ? `${t.admin.messages.you}: ` : ""}
                    {th.lastBody}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : (
        <div className={styles.thread}>
          <div className={styles.threadHead}>
            <button type="button" className={styles.threadBack} onClick={() => setOpenId(null)}>
              ← {t.admin.messages.back}
            </button>
            <span className={styles.threadName}>{t.admin.messages.guest(guestCode(openId))}</span>
            {open && langChip(open.lang)}
          </div>
          <div className={styles.threadLog} ref={logRef} aria-live="polite">
            {messages.map((m) => (
              <div key={m.id} className={styles.threadMsg} data-from={m.sender}>
                <p className={styles.threadMsgBody}>{m.body}</p>
                <span className={styles.threadMsgMeta}>
                  {m.sender === "admin" ? t.admin.messages.you : t.admin.messages.guestLabel} ·{" "}
                  {formatAgo(Math.max(0, now - m.createdAt), lang)}
                </span>
              </div>
            ))}
          </div>
          <form className={styles.replyForm} onSubmit={reply}>
            <textarea
              className={styles.replyInput}
              value={draft}
              rows={1}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                // Enter sends, Shift+Enter adds a line (never mid-IME, e.g. Korean input).
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }}
              placeholder={t.admin.messages.replyPlaceholder}
              maxLength={1000}
              aria-label={t.admin.messages.reply}
            />
            <button type="submit" className={styles.replySend} disabled={busy || !draft.trim()} aria-label={t.admin.messages.send}>
              <SendIcon size={18} />
            </button>
          </form>
          {failed && (
            <p className={styles.formError} role="alert">
              {t.admin.messages.failed}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

type AdminOrder = {
  id: number;
  table: string;
  lines: { id: string; name: string; qty: number; unit: number | null; label: string | null }[];
  total: number;
  unpriced: number;
  createdAt: number;
  channel: "sms" | "telegram";
  smsStatus: "sent" | "failed" | "not_configured" | "pending" | "cancelled";
  error: string | null;
  number: number;
  phone: string | null;
  acceptedAt: number | null;
};
type OrdersData = {
  orders: AdminOrder[];
  sms: { provider: "solapi" | "twilio" | null; to: string };
  telegram: boolean;
};

const PROVIDER_NAME = { solapi: "Solapi", twilio: "Twilio" } as const;

/** "Restoranda" / "Olib ketish": tables 1–12 are dine-in, 13–14 takeaway. */
function TypeChip({ table, t }: { table: string; t: UI }) {
  const type = orderTypeOf(table);
  return (
    <span className={styles.typeChip} data-kind={type}>
      {type === "takeaway" ? t.cart.takeaway : t.cart.dineIn}
    </span>
  );
}

/** Latest table orders (stored on the server) and whether the kitchen SMS is set up. */
/** Orders from the last 12 hours that were delivered (or sent by the guest) but not yet accepted. */
const PENDING_WINDOW_MS = 12 * 60 * 60_000;

function OrdersPanel({
  t,
  lang,
  live,
  now,
  onPending,
}: {
  t: UI;
  lang: Locale;
  live: boolean;
  now: number;
  onPending?: (n: number) => void;
}) {
  const [data, setData] = useState<OrdersData | null>(null);
  const [accepting, setAccepting] = useState<number | null>(null);
  const clock = useMemo(
    () => new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: restaurant.timeZone }),
    [lang],
  );

  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    const load = () =>
      getJson<OrdersData>("/api/admin/orders")
        .then((next) => {
          if (!cancelled) setData(next);
        })
        .catch(() => {});
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [live]);

  // Accept (this device can be the admin's phone or the kitchen's signed-in device). The server
  // records it once and notifies the guest once, however many devices press it.
  const accept = async (id: number) => {
    if (accepting !== null) return;
    setAccepting(id);
    try {
      const response = await postJson(`/api/admin/orders/${id}/accept`);
      if (response.ok) {
        const { acceptedAt } = (await response.json()) as { acceptedAt: number };
        setData((d) => d && { ...d, orders: d.orders.map((o) => (o.id === id ? { ...o, acceptedAt } : o)) });
      }
    } catch {
      // offline: the button stays, so it can be pressed again
    } finally {
      setAccepting(null);
    }
  };

  const pendingCount = (data?.orders ?? []).filter(
    (o) => o.acceptedAt === null && (o.smsStatus === "sent" || o.smsStatus === "not_configured") && now - o.createdAt < PENDING_WINDOW_MS,
  ).length;
  useEffect(() => {
    onPending?.(pendingCount);
  }, [pendingCount, onPending]);

  const status = ({ smsStatus: s, channel }: AdminOrder) => {
    const tg = channel === "telegram";
    return s === "cancelled"
      ? t.admin.orders.cancelled
      : s === "sent"
        ? tg ? t.admin.orders.tgSent : t.admin.orders.sent
        : s === "failed"
          ? tg ? t.admin.orders.tgFailed : t.admin.orders.failed
          : s === "pending"
            ? t.admin.orders.pending
            : tg ? t.admin.orders.tgNotConfigured : t.admin.orders.notConfigured;
  };

  return (
    <section className={`${styles.card} ${styles.wide}`} aria-labelledby="admin-orders">
      <h2 id="admin-orders" className={styles.cardTitle}>
        <BagIcon size={19} />
        {t.admin.orders.title}
      </h2>
      {data &&
        (data.sms.provider ? (
          <p className={styles.muted}>{t.admin.orders.smsOn(PROVIDER_NAME[data.sms.provider], data.sms.to)}</p>
        ) : (
          <p className={styles.warn}>{t.admin.orders.smsMissing}</p>
        ))}
      {data &&
        (data.telegram ? (
          <p className={styles.muted}>{t.admin.orders.tgOn}</p>
        ) : (
          <p className={styles.warn}>{t.admin.orders.tgMissing}</p>
        ))}
      {data === null ? (
        <div className={styles.loadingSmall} aria-busy="true" />
      ) : data.orders.length === 0 ? (
        <p className={styles.muted}>{t.admin.orders.empty}</p>
      ) : (
        <ul className={styles.orderList}>
          {data.orders.map((o) => (
            <li key={o.id} className={styles.orderRow} data-status={o.smsStatus}>
              <div className={styles.orderTop}>
                <span className={styles.orderId}>#{o.number}</span>
                <span className={styles.threadName}>{t.admin.orders.table(o.table)}</span>
                <TypeChip table={o.table} t={t} />
                <span className={styles.threadTime}>
                  {clock.format(o.createdAt)} · {formatAgo(Math.max(0, now - o.createdAt), lang)}
                </span>
                <span className={styles.smsChip} data-status={o.smsStatus}>
                  {status(o)}
                </span>
              </div>
              {o.smsStatus === "failed" && o.error && <p className={styles.orderError}>{o.error}</p>}
              {o.phone && (
                <p className={styles.orderPhone}>
                  <PhoneIcon size={14} />
                  <a href={`tel:${o.phone}`}>{o.phone}</a>
                </p>
              )}
              <ul className={styles.orderLines}>
                {o.lines.map((l) => (
                  <li key={l.id}>
                    <span lang="uz">
                      {l.name} × {l.qty}
                    </span>
                    <span>{l.unit !== null ? formatPrice(l.unit * l.qty) : (l.label ?? t.admin.orders.byStaff)}</span>
                  </li>
                ))}
              </ul>
              <p className={styles.orderTotal}>
                {o.unpriced === o.lines.length ? t.cart.totalByStaff : formatPrice(o.total)}
                {o.unpriced > 0 && o.unpriced < o.lines.length ? " +" : ""}
              </p>
              {(o.smsStatus === "sent" || o.smsStatus === "not_configured" || o.acceptedAt !== null) &&
                (o.acceptedAt !== null ? (
                  <p className={styles.acceptedNote}>
                    <CheckIcon size={15} />
                    {t.admin.orders.acceptedAt(clock.format(o.acceptedAt))}
                  </p>
                ) : (
                  <button
                    type="button"
                    className={styles.acceptBtn}
                    onClick={() => accept(o.id)}
                    disabled={accepting !== null}
                    aria-busy={accepting === o.id || undefined}
                  >
                    <CheckIcon size={16} />
                    {accepting === o.id ? t.admin.orders.accepting : t.admin.orders.accept}
                  </button>
                ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type TableHistoryData = {
  days: number;
  tables: {
    table: string;
    entries: { id: number; number: number; createdAt: number; acceptedAt: number | null; items: { name: string; qty: number }[] }[];
  }[];
};

/** Each table's ordered food over the last 10 days (oldest first); older entries drop out on the server. */
function TableHistoryCard({ t, lang, live }: { t: UI; lang: Locale; live: boolean }) {
  const [data, setData] = useState<TableHistoryData | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    const load = () =>
      getJson<TableHistoryData>("/api/admin/table-history")
        .then((next) => {
          if (!cancelled) setData(next);
        })
        .catch(() => {});
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [live]);

  const byTable = new Map((data?.tables ?? []).map((tb) => [tb.table, tb.entries]));
  const table = picked ?? data?.tables[0]?.table ?? null;
  const entries = table ? (byTable.get(table) ?? []) : [];
  const tables = Array.from({ length: restaurant.tables }, (_, i) => String(i + 1));

  return (
    <section className={`${styles.card} ${styles.wide}`} aria-labelledby="admin-tables">
      <h2 id="admin-tables" className={styles.cardTitle}>
        <ClockIcon size={19} />
        {t.admin.tables.title}
      </h2>
      <p className={styles.muted}>{t.admin.tables.hint}</p>
      {data === null ? (
        <div className={styles.loadingSmall} aria-busy="true" />
      ) : data.tables.length === 0 ? (
        <p className={styles.muted}>{t.admin.tables.empty}</p>
      ) : (
        <>
          <div className={styles.tableChips} role="group" aria-label={t.admin.tables.title}>
            {tables.map((n) => {
              const count = byTable.get(n)?.length ?? 0;
              return (
                <button
                  key={n}
                  type="button"
                  className={styles.tableChip}
                  aria-pressed={n === table}
                  disabled={count === 0}
                  onClick={() => setPicked(n)}
                >
                  {t.admin.tables.table(n)}
                  {count > 0 && <span className={styles.tableChipCount}>{count}</span>}
                </button>
              );
            })}
          </div>
          {table && (
            <>
              <h3 className={styles.subhead}>
                {t.admin.tables.table(table)} · {t.admin.tables.count(entries.length)} <TypeChip table={table} t={t} />
              </h3>
              <ol className={styles.tableLog}>
                {entries.map((e) => (
                  <li key={e.id} className={styles.tableEntry}>
                    <div className={styles.orderTop}>
                      <span className={styles.orderId}>#{e.number}</span>
                      <span className={styles.threadTime}>{formatStamp(e.createdAt, lang, restaurant.timeZone)}</span>
                      {e.acceptedAt !== null && <span className={styles.acceptedChip}>{t.admin.tables.accepted}</span>}
                    </div>
                    <ul className={styles.orderLines}>
                      {e.items.map((item, i) => (
                        <li key={i}>
                          <span lang="uz">{item.name}</span>
                          <span>× {item.qty}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            </>
          )}
        </>
      )}
    </section>
  );
}

type DishForm = {
  id?: string;
  category: CategoryId;
  name: Localized;
  description: Localized;
  ingredients: Localized;
  price: string;
  /** undefined = keep, null = remove the uploaded photo, object = new upload. */
  photo?: { file: string; width: number; height: number } | null;
  preview: string | null;
  active: boolean;
};

const blank = (): Localized => ({ uz: "", ko: "", ru: "", en: "", kk: "", tg: "", ky: "", zh: "" });
const isUploaded = isUploadedMedia;

/**
 * Menu management: edit names, prices, descriptions and photos; add dishes;
 * hide/show them; delete them (menu.ts dishes can be restored). Past orders
 * keep their own copy, so nothing here changes them. Stock is in "Food stock".
 */
function MenuCard({ t, lang, live }: { t: UI; lang: Locale; live: boolean }) {
  const [edits, setEdits] = useState<MenuEdit[] | null>(null);
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<DishForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoProgress, setPhotoProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const load = () =>
    getJson<{ edits: MenuEdit[] }>("/api/admin/menu")
      .then((d) => setEdits(d.edits))
      .catch(() => {});
  useEffect(() => {
    if (live) load();
  }, [live]);
  const refresh = () => {
    load();
    void reloadMenu(); // the rest of the dashboard (stock list, names) too
  };

  const byId = new Map((edits ?? []).map((e) => [e.id, e]));
  // Every dish with its edits (hidden ones too): menu.ts dishes first, then added ones.
  const rows = [
    ...builtInDishes().map((base) => ({ base: base as Dish | undefined, edit: byId.get(base.id) })),
    ...(edits ?? []).filter((e) => e.custom).map((edit) => ({ base: undefined, edit: edit as MenuEdit | undefined })),
  ].map(({ base, edit }) => ({
    dish: mergeDish(base, edit && { ...edit, active: true, deleted: false })!,
    custom: !base,
    active: edit?.active ?? true,
    deleted: edit?.deleted ?? false,
  }));
  const q = query.trim().toLowerCase();
  const shown = rows.filter((r) => !r.deleted && (!q || r.dish.name.uz.toLowerCase().includes(q) || r.dish.name[lang].toLowerCase().includes(q)));
  const deleted = rows.filter((r) => r.deleted);

  const open = (dish?: Dish, active = true) => {
    setError(null);
    setForm(
      dish
        ? {
            id: dish.id,
            category: dish.category,
            name: { ...dish.name },
            description: { ...dish.description },
            ingredients: { ...dish.ingredients },
            price: dish.price === null ? "" : String(dish.price),
            preview: dish.photo?.src.src ?? null,
            active,
          }
        : { category: "mains", name: blank(), description: blank(), ingredients: blank(), price: "", preview: null, active: true },
    );
  };

  const act = async (id: string, action: "activate" | "deactivate" | "restore") => {
    await postJson(`/api/admin/menu/${encodeURIComponent(id)}`, { action }).catch(() => {});
    refresh();
  };
  const remove = async (id: string) => {
    if (confirming !== id) {
      setConfirming(id);
      return;
    }
    setConfirming(null);
    await fetch(`/api/admin/menu/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
    refresh();
  };

  const pickPhoto = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file || photoBusy) return;
    setPhotoBusy(true);
    setPhotoProgress(0);
    setError(null);
    const failure = await uploadMedia(file, "/api/admin/menu/photo", t, setPhotoProgress, (body) => {
      const b = body as { file: string; width: number; height: number; src: string };
      setForm((f) => f && { ...f, photo: { file: b.file, width: b.width, height: b.height }, preview: b.src });
    });
    if (failure) setError(failure);
    setPhotoBusy(false);
  };

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!form || busy || photoBusy) return;
    if (!form.name.uz.trim()) {
      setError(t.admin.menu.nameRequired);
      return;
    }
    const digits = form.price.replace(/\D/g, "");
    setBusy(true);
    setError(null);
    try {
      const response = await postJson("/api/admin/menu", {
        id: form.id,
        category: form.category,
        name: form.name,
        description: form.description,
        ingredients: form.ingredients,
        price: digits ? Number(digits) : null,
        ...(form.photo !== undefined ? { photo: form.photo } : {}),
        active: form.active,
      });
      if (!response.ok) throw new Error(String(response.status));
      setForm(null);
      refresh();
    } catch {
      setError(t.admin.menu.failed);
    } finally {
      setBusy(false);
    }
  };

  const setText = (field: "name" | "description" | "ingredients", l: Locale, value: string) => setForm((f) => f && { ...f, [field]: { ...f[field], [l]: value } });
  const categoryLabel = (id: CategoryId) => categories.find((c) => c.id === id)?.label[lang] ?? id;

  return (
    <section className={`${styles.card} ${styles.wide}`} aria-labelledby="admin-menu">
      <h2 id="admin-menu" className={styles.cardTitle}>
        <MenuIcon size={19} />
        {t.admin.menu.title}
      </h2>
      <p className={styles.muted}>{t.admin.menu.hint}</p>
      {form ? (
        <form className={styles.menuForm} onSubmit={save}>
          <h3 className={styles.subhead}>{form.id ? `${t.admin.menu.edit}: ${form.name.uz}` : t.admin.menu.add}</h3>
          <fieldset className={styles.menuFields}>
            <legend>{t.admin.menu.name}</legend>
            {locales.map((l) => (
              <label key={l} className={styles.menuField}>
                <span>{localeNames[l]}</span>
                <input value={form.name[l]} maxLength={80} required={l === "uz"} lang={l} onChange={(e) => setText("name", l, e.target.value)} />
              </label>
            ))}
          </fieldset>
          <fieldset className={styles.menuFields}>
            <legend>{t.admin.menu.description}</legend>
            {locales.map((l) => (
              <label key={l} className={styles.menuField}>
                <span>{localeNames[l]}</span>
                <textarea value={form.description[l]} maxLength={600} rows={2} lang={l} onChange={(e) => setText("description", l, e.target.value)} />
              </label>
            ))}
          </fieldset>
          <fieldset className={styles.menuFields}>
            <legend>{t.ingredients}</legend>
            {locales.map((l) => (
              <label key={l} className={styles.menuField}>
                <span>{localeNames[l]}</span>
                <textarea value={form.ingredients[l]} maxLength={300} rows={2} lang={l} onChange={(e) => setText("ingredients", l, e.target.value)} />
              </label>
            ))}
          </fieldset>
          <div className={styles.menuFields}>
            <label className={styles.menuField}>
              <span>{t.admin.menu.category}</span>
              <select value={form.category} onChange={(e) => setForm((f) => f && { ...f, category: e.target.value as CategoryId })}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label[lang]}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.menuField}>
              <span>{t.admin.menu.price}</span>
              <input
                inputMode="numeric"
                value={form.price}
                placeholder={t.admin.menu.priceHint}
                onChange={(e) => setForm((f) => f && { ...f, price: e.target.value.replace(/[^\d,]/g, "") })}
              />
            </label>
          </div>
          <div className={styles.menuPhotoRow}>
            {form.preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={form.preview} alt="" className={styles.menuPhoto} />
            ) : (
              <span className={styles.menuPhoto} />
            )}
            <label className={styles.secondaryBtn} aria-disabled={photoBusy || undefined}>
              <GalleryIcon size={17} />
              {photoBusy ? (photoProgress >= 1 ? t.admin.gallery.processing : `${t.admin.menu.uploading} ${Math.round(photoProgress * 100)}%`) : t.admin.menu.choosePhoto}
              <input type="file" accept={mediaAccept(true)} hidden disabled={photoBusy} onChange={(e) => pickPhoto(e.target.files)} />
            </label>
            {isUploaded(form.preview ?? undefined) && (
              <button type="button" className={styles.linkBtn} onClick={() => setForm((f) => f && { ...f, photo: null, preview: null })}>
                {t.admin.menu.removePhoto}
              </button>
            )}
          </div>
          <label className={styles.menuCheck}>
            <input type="checkbox" checked={form.active} onChange={(e) => setForm((f) => f && { ...f, active: e.target.checked })} />
            {t.admin.menu.on}
          </label>
          {error && (
            <p className={styles.formError} role="alert">
              {error}
            </p>
          )}
          <div className={styles.menuButtons}>
            <button type="submit" className={styles.primaryBtn} disabled={busy || photoBusy}>
              {busy ? t.admin.menu.saving : t.admin.menu.save}
            </button>
            <button type="button" className={styles.secondaryBtn} onClick={() => setForm(null)} disabled={busy}>
              {t.admin.menu.cancel}
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className={styles.uploadRow}>
            <input
              className={styles.captionInput}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.admin.menu.search}
              aria-label={t.admin.menu.search}
            />
            <button type="button" className={styles.primaryBtn} onClick={() => open()}>
              {t.admin.menu.add}
            </button>
          </div>
          {edits === null ? (
            <div className={styles.loadingSmall} aria-busy="true" />
          ) : shown.length === 0 ? (
            <p className={styles.muted}>{t.admin.menu.empty}</p>
          ) : (
            <ul className={styles.menuList}>
              {shown.map(({ dish, custom, active }) => (
                <li key={dish.id} className={styles.menuRow} data-off={!active || undefined}>
                  {dish.photo ? (
                    <Image src={dish.photo.src} loader={imageLoader(dish.photo.src.src)} alt="" width={56} height={42} className={styles.menuThumb} />
                  ) : (
                    <span className={styles.menuThumb} />
                  )}
                  <span className={styles.stockName}>
                    <span lang="uz">{dish.name.uz}</span>
                    <span className={styles.stockAlt}>
                      {categoryLabel(dish.category)} · {dish.price === null ? t.admin.orders.byStaff : formatPrice(dish.price)}
                      {custom ? ` · ${t.admin.menu.added}` : ""}
                      {active ? "" : ` · ${t.admin.menu.off}`}
                    </span>
                  </span>
                  <span className={styles.menuActions}>
                    <button type="button" className={styles.linkBtn} data-tone="plain" onClick={() => act(dish.id, active ? "deactivate" : "activate")}>
                      {active ? t.admin.menu.turnOff : t.admin.menu.turnOn}
                    </button>
                    <button type="button" className={styles.linkBtn} data-tone="plain" onClick={() => open(dish, active)}>
                      {t.admin.menu.edit}
                    </button>
                    <button type="button" className={styles.linkBtn} onClick={() => remove(dish.id)}>
                      {confirming === dish.id ? t.admin.menu.confirmRemove : t.admin.menu.remove}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {deleted.length > 0 && (
            <details className={styles.menuDeleted}>
              <summary>
                {t.admin.menu.deleted} ({deleted.length})
              </summary>
              <ul className={styles.menuList}>
                {deleted.map(({ dish }) => (
                  <li key={dish.id} className={styles.menuRow} data-off>
                    <span className={styles.stockName}>
                      <span lang="uz">{dish.name.uz}</span>
                    </span>
                    <button type="button" className={styles.linkBtn} data-tone="plain" onClick={() => act(dish.id, "restore")}>
                      {t.admin.menu.restore}
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

type StockMap = Record<string, { qty: number | null; soldOut: boolean }>;

/**
 * Food stock: portions left per dish (empty = no limit) and a SOLD OUT switch.
 * Orders take from the stock on the server; guests see "Only N left" at 4 or
 * fewer and SOLD OUT at 0.
 */
function StockCard({ t, lang, live }: { t: UI; lang: Locale; live: boolean }) {
  const [stock, setStock] = useState<StockMap | null>(null);
  const [query, setQuery] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({}); // quantities being typed
  const [saved, setSaved] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // Saves go out one at a time, in order; each one builds on what the previous one stored,
  // so a quantity typed and SOLD OUT pressed right after never overwrite each other.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef<StockMap>({});
  const pending = useRef(0);

  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    const load = () =>
      getJson<{ stock: StockMap }>("/api/admin/stock")
        .then((next) => {
          if (cancelled || pending.current > 0) return; // a save in flight is newer than this
          latest.current = next.stock;
          setStock(next.stock);
        })
        .catch(() => {});
    load();
    const timer = setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [live]);

  /** A typed quantity: number, null (empty = no limit) or undefined (not a valid number). */
  const parse = (raw: string): number | null | undefined => {
    const text = raw.trim();
    if (text === "") return null;
    const n = Number(text);
    return Number.isInteger(n) && n >= 0 && n <= 9999 ? n : undefined;
  };

  /** `typed`: the input text this save stores (its draft is cleared only if it's still that text). */
  const save = (id: string, patch: { qty?: number | null; toggleSoldOut?: boolean }, typed?: string) => {
    setFailed(false);
    pending.current += 1;
    queue.current = queue.current.then(async () => {
      const current = latest.current[id];
      const qty = patch.qty !== undefined ? patch.qty : (current?.qty ?? null);
      const soldOut = patch.toggleSoldOut ? !current?.soldOut : Boolean(current?.soldOut);
      try {
        const response = await postJson("/api/admin/stock", { dishId: id, qty, soldOut });
        if (!response.ok) throw new Error(String(response.status));
        const next = { ...latest.current };
        if (qty === null && !soldOut) delete next[id];
        else next[id] = { qty, soldOut };
        latest.current = next;
        setStock(next);
        if (typed !== undefined) {
          setDrafts((d) => {
            if (d[id] !== typed) return d; // typed again meanwhile: keep the newer text
            const rest = { ...d };
            delete rest[id];
            return rest;
          });
        }
        setSaved(id);
      } catch {
        setFailed(true);
      } finally {
        pending.current -= 1;
      }
    });
  };

  const commit = (id: string) => {
    if (drafts[id] === undefined) return;
    const qty = parse(drafts[id]);
    if (qty === undefined) {
      setFailed(true);
      return;
    }
    save(id, { qty }, drafts[id]);
  };

  const q = query.trim().toLowerCase();
  // The live menu (added dishes included, hidden ones left out).
  const list = q ? dishes.filter((d) => d.name.uz.toLowerCase().includes(q) || d.name[lang].toLowerCase().includes(q)) : dishes;

  return (
    <section className={`${styles.card} ${styles.wide}`} aria-labelledby="admin-stock">
      <h2 id="admin-stock" className={styles.cardTitle}>
        <BagIcon size={19} />
        {t.admin.stock.title}
      </h2>
      <p className={styles.muted}>{t.admin.stock.hint}</p>
      <input
        className={styles.captionInput}
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t.admin.stock.search}
        aria-label={t.admin.stock.search}
      />
      {failed && (
        <p className={styles.formError} role="alert">
          {t.admin.stock.failed}
        </p>
      )}
      {stock === null ? (
        <div className={styles.loadingSmall} aria-busy="true" />
      ) : list.length === 0 ? (
        <p className={styles.muted}>{t.admin.stock.empty}</p>
      ) : (
        <ul className={styles.stockList}>
          {list.map((dish) => {
            const entry = stock[dish.id];
            const soldOut = Boolean(entry?.soldOut) || entry?.qty === 0;
            return (
              <li key={dish.id} className={styles.stockRow} data-soldout={soldOut || undefined}>
                <span className={styles.stockName}>
                  <span lang="uz">{dish.name.uz}</span>
                  {lang !== "uz" && <span className={styles.stockAlt}>{dish.name[lang]}</span>}
                </span>
                {saved === dish.id && (
                  <span className={styles.stockSaved} title={t.admin.stock.saved}>
                    <CheckIcon size={15} />
                  </span>
                )}
                <input
                  className={styles.stockInput}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={9999}
                  placeholder="∞"
                  title={t.admin.stock.unlimited}
                  aria-label={`${dish.name.uz}: ${t.admin.stock.qty}`}
                  value={drafts[dish.id] ?? (entry?.qty ?? "")}
                  onChange={(e) => setDrafts((d) => ({ ...d, [dish.id]: e.target.value }))}
                  onBlur={() => commit(dish.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                />
                <button
                  type="button"
                  className={styles.soldOutToggle}
                  aria-pressed={Boolean(entry?.soldOut)}
                  onClick={() => save(dish.id, { toggleSoldOut: true })} // a typed quantity was saved on blur, just before
                >
                  {t.admin.stock.markSoldOut}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Push alerts on the admin's own device (new guests, orders, messages). */
function AlertsCard({ t, lang }: { t: UI; lang: Locale }) {
  const [push, setPush] = useState<{ status: PushStatus | "loading"; key: string | null }>({ status: "loading", key: null });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    readPushStatus(ADMIN_PUSH)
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

  const on = push.status === "on";
  useEffect(() => {
    if (on) updatePushLanguage(lang, ADMIN_PUSH).catch(() => {});
  }, [on, lang]);

  const toggle = async () => {
    if (busy || !push.key) return;
    setBusy(true);
    setFailed(false);
    try {
      const status = on ? await disablePush(ADMIN_PUSH) : await enablePush(push.key, lang, ADMIN_PUSH);
      setPush((p) => ({ ...p, status }));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const a = t.admin.alerts;
  const note =
    push.status === "unsupported"
      ? a.unsupported
      : push.status === "install"
        ? a.install
        : push.status === "denied"
          ? a.denied
          : push.status === "unavailable"
            ? a.unavailable
            : null;
  const canToggle = push.status === "on" || push.status === "off" || push.status === "loading";

  return (
    <section className={`${styles.card} ${styles.wide}`} aria-labelledby="admin-alerts">
      <h2 id="admin-alerts" className={styles.cardTitle}>
        <BellIcon size={19} />
        {a.title}
      </h2>
      <p className={styles.muted}>{a.about}</p>
      {on && <p className={styles.formOk}>{a.on}</p>}
      {note && <p className={styles.warn}>{note}</p>}
      {canToggle && (
        <button
          type="button"
          className={on ? styles.secondaryBtn : styles.primaryBtn}
          onClick={toggle}
          disabled={busy || push.status === "loading"}
          aria-busy={busy || undefined}
        >
          <BellIcon size={18} />
          {busy || push.status === "loading" ? a.working : on ? a.disable : a.enable}
        </button>
      )}
      {failed && (
        <p className={styles.formError} role="alert">
          {a.error}
        </p>
      )}
    </section>
  );
}

/* Recipient groups (who) and languages (which subscribers of the group). */
const PUSH_GROUPS = ["guests", "chat", "staff"] as const;
type PushGroup = (typeof PUSH_GROUPS)[number];
type PushAudience = Record<PushGroup, Record<"all" | Locale, number>>;
const PUSH_LANGS = ["all", "uz", "en", "ko", "ru", "kk", "tg", "ky"] as const;

/** POST with a time limit, so a request that hangs can't keep the button busy. */
async function postJsonWithin(url: string, body: unknown, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function randomId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

type SendState = { key: string; sendId: string; after: number; sent: number; failed: number; total: number };

function PushComposer({ stats, lang, t }: { stats: AdminStats; lang: Locale; t: UI }) {
  const p = t.admin.push;
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [url, setUrl] = useState("/");
  const [group, setGroup] = useState<PushGroup>("guests");
  const [audienceLang, setAudienceLang] = useState<"all" | Locale>("all");
  const [audience, setAudience] = useState<PushAudience | null>(null);
  const [audienceTick, setAudienceTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);
  const sending = useRef(false); // a second press can't start a second send
  const resume = useRef<SendState | null>(null); // a send cut off midway: the next press continues it

  // Devices per group and language (fresh after every send: gone subscriptions are removed).
  useEffect(() => {
    let cancelled = false;
    fetch("/api/admin/push", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ audience: PushAudience }>) : null))
      .then((data) => {
        if (!cancelled && data) setAudience(data.audience);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [stats.subscribers, audienceTick]);

  const disabledReason = !stats.pushEnabled ? p.notConfigured : null;
  const recipients = audience ? audience[group][audienceLang] : group === "guests" && audienceLang === "all" ? stats.subscribers : null;

  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (sending.current || disabledReason) return;
    const cleanTitle = title.trim();
    const cleanBody = body.trim();
    if (!cleanTitle || !cleanBody) {
      setResult({ tone: "error", text: p.required });
      return;
    }
    if (recipients === 0) {
      setResult({ tone: "error", text: p.noRecipients });
      return;
    }
    sending.current = true;
    setBusy(true);
    setResult(null);
    // The same message to the same recipients after a cut-off: only those not reached yet.
    const key = JSON.stringify([cleanTitle, cleanBody, url, group, audienceLang]);
    const state: SendState =
      resume.current?.key === key
        ? resume.current
        : { key, sendId: randomId(), after: 0, sent: 0, failed: 0, total: recipients ?? 0 };
    const fresh = state.after === 0;
    resume.current = null;
    setProgress({ done: state.sent + state.failed, total: state.total });
    try {
      for (;;) {
        // A lost reply is asked again with the same part id: the server never sends a part twice.
        let response: Response | null = null;
        for (let attempt = 0; attempt < 3 && !response; attempt++) {
          try {
            response = await postJsonWithin(
              "/api/admin/push",
              { title: cleanTitle, body: cleanBody, url, lang: audienceLang, group, sendId: state.sendId, after: state.after },
              30_000,
            );
          } catch {
            if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1500));
          }
        }
        if (!response) throw new Error("network");
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as { total: number; sent: number; failed: number; next: number | null };
        if (fresh && state.after === 0) state.total = data.total;
        state.sent += data.sent;
        state.failed += data.failed;
        state.total = Math.max(state.total, state.sent + state.failed);
        setProgress({ done: state.sent + state.failed, total: state.total });
        if (data.next === null) break;
        state.after = data.next;
      }
      setResult(
        state.failed > 0
          ? { tone: "warn", text: p.partial(state.sent, state.total) }
          : { tone: "ok", text: p.sent(state.sent, state.total) },
      );
      setTitle("");
      setBody("");
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code === "401") {
        setResult({ tone: "error", text: p.expired });
      } else {
        resume.current = state; // pressing Send again continues with the rest only
        const reached = state.sent + state.failed;
        setResult({
          tone: "error",
          text: reached > 0 ? p.stopped(state.sent, state.total) : code === "network" ? t.cart.offline : p.failed,
        });
      }
    } finally {
      sending.current = false;
      setBusy(false);
      setProgress(null);
      setAudienceTick((n) => n + 1);
    }
  };

  const off = !!disabledReason || busy;
  return (
    <section className={`${styles.card} ${styles.wide}`}>
      <h2 className={styles.cardTitle}>
        <BellIcon size={19} />
        {p.title}
        <span className={styles.cardMeta}>{p.subscribers(stats.subscribers)}</span>
      </h2>
      {disabledReason ? (
        <p className={styles.muted}>{disabledReason}</p>
      ) : (
        stats.subscribers === 0 && <p className={styles.muted}>{p.noSubscribers}</p>
      )}
      <form className={styles.pushForm} onSubmit={send} noValidate>
        <label className={styles.field}>
          <span>{p.heading}</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} disabled={off} />
        </label>
        <label className={styles.field}>
          <span>{p.message}</span>
          <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={240} rows={3} disabled={off} />
        </label>
        <fieldset className={styles.pushChoice} disabled={off}>
          <legend>{p.audience}</legend>
          <div className={styles.pushGroups}>
            {PUSH_GROUPS.map((g) => (
              <label key={g} className={styles.pushGroup} data-active={group === g || undefined}>
                <input type="radio" name="push-group" value={g} checked={group === g} onChange={() => setGroup(g)} />
                <span className={styles.pushGroupText}>
                  <strong>{p.groups[g].name}</strong>
                  <small>{p.groups[g].hint}</small>
                </span>
                <span className={styles.pushGroupCount}>{audience ? audience[g][audienceLang] : "…"}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className={styles.pushChoice} disabled={off}>
          <legend>{p.language}</legend>
          <div className={styles.pushLangs}>
            {PUSH_LANGS.map((l) => (
              <label key={l} className={styles.pushLang} data-active={audienceLang === l || undefined}>
                <input type="radio" name="push-lang" value={l} checked={audienceLang === l} onChange={() => setAudienceLang(l)} />
                {l === "all" ? p.everyone : localeNames[l]}
              </label>
            ))}
          </div>
        </fieldset>
        <label className={styles.field}>
          <span>{p.opens}</span>
          <select value={url} onChange={(e) => setUrl(e.target.value)} disabled={off}>
            {SCREEN_PATHS.map((path) => (
              <option key={path} value={path}>
                {screenLabel(path, t, lang)}
              </option>
            ))}
          </select>
        </label>
        {!disabledReason && recipients !== null && (
          <p className={recipients === 0 ? styles.formError : styles.pushSummary}>
            {recipients === 0 ? p.noRecipients : p.recipients(recipients)}
          </p>
        )}
        <button
          type="submit"
          className={styles.primaryBtn}
          disabled={off || recipients === 0}
          aria-busy={busy || undefined}
        >
          <SendIcon size={18} />
          {busy ? (progress && progress.total > 0 ? p.progress(progress.done, progress.total) : p.sending) : p.send}
        </button>
        {progress && progress.total > 0 && (
          <progress className={styles.pushProgress} max={progress.total} value={progress.done} />
        )}
        {result && (
          <p
            className={result.tone === "ok" ? styles.formOk : result.tone === "warn" ? styles.formWarn : styles.formError}
            role={result.tone === "error" ? "alert" : "status"}
          >
            {result.text}
          </p>
        )}
      </form>
    </section>
  );
}

/* ── Restaurant Wi-Fi (networks allowed to order) ───────────────────────── */
type NetworkData = { configured: string[]; saved: string[]; current: { ip: string; entry: string; allowed: boolean } | null };

function NetworkCard({ t }: { t: UI }) {
  const [data, setData] = useState<NetworkData | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => getJson<NetworkData>("/api/admin/network").then(setData).catch(() => {});
  useEffect(() => {
    load();
  }, []);
  const send = async (method: "POST" | "DELETE", body?: unknown) => {
    setBusy(true);
    try {
      const response = await fetch("/api/admin/network", {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.ok) setData((await response.json()) as NetworkData);
    } finally {
      setBusy(false);
    }
  };
  const fixed = data?.configured.filter((c) => c !== "*") ?? [];
  return (
    <section className={styles.card} aria-labelledby="admin-network">
      <h2 id="admin-network" className={styles.cardTitle}>
        <WifiIcon size={19} />
        {t.admin.network.title}
      </h2>
      <p className={styles.muted}>{t.admin.network.hint}</p>
      {data === null ? (
        <div className={styles.loadingSmall} aria-busy="true" />
      ) : (
        <>
          {data.current ? (
            <p className={styles.netCurrent}>
              {t.admin.network.current(data.current.ip)} ·{" "}
              <strong data-ok={data.current.allowed}>{data.current.allowed ? t.admin.network.allowed : t.admin.network.notAllowed}</strong>
            </p>
          ) : (
            <p className={styles.warn}>{t.admin.network.unknown}</p>
          )}
          <ul className={styles.netList}>
            {fixed.map((c) => (
              <li key={c} className={styles.netRow}>
                <code>{c}</code>
                <span className={styles.langChip}>{t.admin.network.fixed}</span>
              </li>
            ))}
            {data.saved.map((c) => (
              <li key={c} className={styles.netRow}>
                <code>{c}</code>
                <button type="button" className={styles.linkBtn} disabled={busy} onClick={() => send("DELETE", { cidr: c })}>
                  {t.admin.network.remove}
                </button>
              </li>
            ))}
          </ul>
          {data.current && !data.current.allowed && (
            <button type="button" className={styles.secondaryBtn} disabled={busy} onClick={() => send("POST")}>
              {t.admin.network.add}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/* ── Admin devices (max 5) ──────────────────────────────────────────────── */
type DevicesData = { devices: { id: number; label: string; createdAt: number; lastSeen: number }[]; current: number; max: number };

function DevicesCard({ t, lang, now }: { t: UI; lang: Locale; now: number }) {
  const [data, setData] = useState<DevicesData | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const load = () => getJson<DevicesData>("/api/admin/devices").then(setData).catch(() => {});
  useEffect(() => {
    load();
  }, []);
  const remove = async (id: number) => {
    if (confirming !== id) {
      setConfirming(id);
      return;
    }
    setConfirming(null);
    const response = await fetch(`/api/admin/devices/${id}`, { method: "DELETE" });
    const body = (await response.json().catch(() => null)) as { self?: boolean } | null;
    if (body?.self) window.location.reload(); // this device signed itself out
    else load();
  };
  return (
    <section className={styles.card} aria-labelledby="admin-devices">
      <h2 id="admin-devices" className={styles.cardTitle}>
        <PhoneIcon size={19} />
        {t.admin.devices.title}
      </h2>
      {data === null ? (
        <div className={styles.loadingSmall} aria-busy="true" />
      ) : (
        <>
          <p className={styles.muted}>{t.admin.devices.count(data.devices.length, data.max)}</p>
          <ul className={styles.netList}>
            {data.devices.map((d) => (
              <li key={d.id} className={styles.netRow}>
                <span className={styles.devName}>
                  {d.label}
                  {d.id === data.current && <span className={styles.langChip}>{t.admin.devices.thisDevice}</span>}
                  <small>{t.admin.devices.lastSeen(formatAgo(Math.max(0, now - d.lastSeen), lang))}</small>
                </span>
                <button type="button" className={styles.linkBtn} onClick={() => remove(d.id)}>
                  {confirming === d.id ? t.admin.devices.confirm : t.admin.devices.remove}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/* ── Gallery management (upload / delete / hide built-in photos) ────────── */
type AdminMedia = { id: string; kind: "photo" | "video"; src: string; thumb: string | null; caption: string; size: number };
type GalleryData = { uploads: AdminMedia[]; hidden: string[] };

const MB = 1024 * 1024;
const MEDIA_TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" };
const isHeic = (file: File) => /^image\/hei[cf]/.test(file.type) || /\.hei[cf]$/i.test(file.name);
// iPhone/iPad turn HEIC photos into JPEG themselves when HEIC isn't in the list; elsewhere it's offered and converted here.
const isAppleTouch = () => typeof navigator !== "undefined" && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
const mediaAccept = (photosOnly = false) =>
  (photosOnly ? "image/jpeg,image/png,image/webp" : "image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm") +
  (isAppleTouch() ? "" : ",image/heic,image/heif,.heic,.heif");

/** HEIC → JPEG in the browser (works where the browser can show HEIC, e.g. Safari); null if it can't. */
async function heicToJpeg(file: File): Promise<Blob | null> {
  const draw = (source: CanvasImageSource, w: number, h: number) => {
    const scale = Math.min(1, 4096 / Math.max(w, h)); // phone canvas limits; the server resizes to 1600 px anyway
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
    return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  };
  try {
    const bitmap = await createImageBitmap(file);
    return await draw(bitmap, bitmap.width, bitmap.height);
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = new window.Image(); // (Image is next/image here)
      img.src = url;
      await img.decode();
      return await draw(img, img.naturalWidth, img.naturalHeight);
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/**
 * Uploads one photo/video as the raw request body with upload progress (XMLHttpRequest — fetch has none).
 * Returns null when done, or the message to show. `onDone` gets the server's reply.
 */
async function uploadMedia(
  file: File,
  url: string,
  t: UI,
  onProgress: (p: number) => void,
  onDone?: (body: unknown) => void,
  method: "POST" | "PUT" = "POST",
): Promise<string | null> {
  let body: Blob = file;
  let type = file.type || MEDIA_TYPES[file.name.split(".").pop()?.toLowerCase() ?? ""] || "";
  if (isHeic(file)) {
    const jpeg = await heicToJpeg(file);
    if (!jpeg) return t.admin.gallery.heic;
    body = jpeg;
    type = "image/jpeg";
  }
  if (!type) return t.admin.gallery.badType;
  if (body.size > (type.startsWith("video/") ? 95 : 40) * MB) return t.admin.gallery.tooLarge;
  const reply = await new Promise<{ status: number; json: { error?: string } | null }>((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.setRequestHeader("Content-Type", type);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let json = null;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {}
      resolve({ status: xhr.status, json });
    };
    xhr.onerror = xhr.onabort = () => resolve({ status: 0, json: null });
    xhr.send(body);
  });
  if (reply.status === 200 || reply.status === 201) {
    onDone?.(reply.json);
    return null;
  }
  const code = reply.json?.error;
  if (code === "storage_not_configured") return t.admin.gallery.storageMissing;
  return reply.status === 413 ? t.admin.gallery.tooLarge : code === "unsupported_type" || code === "unreadable_image" ? t.admin.gallery.badType : t.admin.gallery.failed;
}

type UploadItem = { key: number; file: File; caption: string; status: "waiting" | "uploading" | "done" | "failed"; progress: number; error?: string };

function GalleryCard({ t }: { t: UI }) {
  const [data, setData] = useState<GalleryData | null>(null);
  const [caption, setCaption] = useState("");
  const [queue, setQueue] = useState<UploadItem[]>([]);
  const [confirming, setConfirming] = useState<string | null>(null);
  // Replacing an uploaded item's file: its progress, then done or the error.
  const [swap, setSwap] = useState<{ id: string; progress: number; done?: boolean; error?: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const chain = useRef<Promise<void>>(Promise.resolve()); // one upload at a time, in order
  const nextKey = useRef(0);
  const load = () => getJson<GalleryData>("/api/admin/gallery").then(setData).catch(() => {});
  useEffect(() => {
    load();
  }, []);

  const patch = (key: number, change: Partial<UploadItem>) => setQueue((q) => q.map((i) => (i.key === key ? { ...i, ...change } : i)));

  // Any number of files: each is streamed on its own (nothing big held in memory), with its progress;
  // a failed one can be retried. Every finished upload shows in the list — and the Gallery page — at once.
  const enqueue = (items: UploadItem[]) => {
    chain.current = chain.current.then(async () => {
      for (const item of items) {
        patch(item.key, { status: "uploading", progress: 0, error: undefined });
        const error = await uploadMedia(item.file, `/api/admin/gallery?caption=${encodeURIComponent(item.caption)}`, t, (p) => patch(item.key, { progress: p }));
        patch(item.key, error ? { status: "failed", error } : { status: "done", progress: 1 });
        if (!error) load();
      }
    });
  };

  const pick = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const items: UploadItem[] = Array.from(files).map((file) => ({ key: nextKey.current++, file, caption: caption.trim(), status: "waiting", progress: 0 }));
    setQueue((q) => [...q.filter((i) => i.status !== "done"), ...items]);
    setCaption("");
    if (fileRef.current) fileRef.current.value = "";
    enqueue(items);
  };

  const remove = async (id: string) => {
    if (confirming !== id) {
      setConfirming(id);
      return;
    }
    setConfirming(null);
    await fetch(`/api/admin/gallery/${encodeURIComponent(id)}`, { method: "DELETE" });
    load();
  };
  const restore = async (id: string) => {
    await fetch(`/api/admin/gallery/${encodeURIComponent(id)}`, { method: "POST" });
    load();
  };
  // The old file stays until the new one is stored — a failed replacement changes nothing.
  const replace = async (id: string, input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file || (swap && !swap.done && !swap.error)) return;
    setSwap({ id, progress: 0 });
    const error = await uploadMedia(file, `/api/admin/gallery/${encodeURIComponent(id)}`, t, (p) => setSwap({ id, progress: p }), undefined, "PUT");
    setSwap(error ? { id, progress: 0, error } : { id, progress: 1, done: true });
    load();
  };
  const swapping = Boolean(swap && !swap.done && !swap.error);

  const hidden = new Set(data?.hidden ?? []);
  return (
    <section className={`${styles.card} ${styles.wide}`} aria-labelledby="admin-gallery">
      <h2 id="admin-gallery" className={styles.cardTitle}>
        <GalleryIcon size={19} />
        {t.admin.gallery.title}
      </h2>
      <div className={styles.uploadRow}>
        <input
          className={styles.captionInput}
          value={caption}
          maxLength={80}
          onChange={(e) => setCaption(e.target.value)}
          placeholder={t.admin.gallery.caption}
          aria-label={t.admin.gallery.caption}
        />
        <label className={styles.primaryBtn}>
          <GalleryIcon size={18} />
          {t.admin.gallery.upload}
          <input ref={fileRef} type="file" accept={mediaAccept()} multiple hidden onChange={(e) => pick(e.target.files)} />
        </label>
      </div>
      <p className={styles.muted}>{t.admin.gallery.limits}</p>
      {queue.length > 0 && (
        <ul className={styles.uploadQueue}>
          {queue.map((i) => (
            <li key={i.key} className={styles.uploadItem} data-status={i.status}>
              <span className={styles.uploadName}>{i.file.name}</span>
              {i.status === "failed" ? (
                <>
                  <span className={styles.uploadError}>{i.error}</span>
                  <button
                    type="button"
                    className={styles.linkBtn}
                    onClick={() => {
                      patch(i.key, { status: "waiting", error: undefined, progress: 0 });
                      enqueue([i]);
                    }}
                  >
                    {t.admin.gallery.retry}
                  </button>
                </>
              ) : i.status === "done" ? (
                <span className={styles.uploadDone}>
                  <CheckIcon size={14} />
                  {t.admin.gallery.done}
                </span>
              ) : (
                <>
                  <progress className={styles.uploadBar} max={1} value={i.progress} />
                  <span className={styles.uploadPct}>{i.status === "uploading" && i.progress >= 1 ? t.admin.gallery.processing : `${Math.round(i.progress * 100)}%`}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {data === null ? (
        <div className={styles.loadingSmall} aria-busy="true" />
      ) : (
        <ul className={styles.mediaGrid}>
          {data.uploads.map((m) => (
            <li key={m.id} className={styles.mediaItem}>
              {m.kind === "photo" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={m.thumb ?? m.src} alt="" loading="lazy" className={styles.mediaThumb} />
              ) : (
                <video src={`${m.src}#t=0.1`} muted playsInline preload="metadata" className={styles.mediaThumb} />
              )}
              <span className={styles.mediaCaption}>{m.caption || (m.kind === "video" ? "Video" : "")}</span>
              {swap?.id === m.id &&
                (swap.error ? (
                  <span className={styles.uploadError} role="alert">
                    {swap.error}
                  </span>
                ) : swap.done ? (
                  <span className={styles.uploadDone}>
                    <CheckIcon size={14} />
                    {t.admin.gallery.done}
                  </span>
                ) : (
                  <span className={styles.mediaSwap}>
                    <progress className={styles.uploadBar} max={1} value={swap.progress} />
                    <span className={styles.uploadPct}>{swap.progress >= 1 ? t.admin.gallery.processing : `${Math.round(swap.progress * 100)}%`}</span>
                  </span>
                ))}
              <span className={styles.mediaActions}>
                <label className={styles.linkBtn} data-tone="plain" aria-disabled={swapping || undefined}>
                  {t.admin.gallery.replace}
                  <input type="file" accept={mediaAccept()} hidden disabled={swapping} onChange={(e) => replace(m.id, e.currentTarget)} />
                </label>
                <button type="button" className={styles.linkBtn} onClick={() => remove(m.id)} disabled={swap?.id === m.id && swapping}>
                  {confirming === m.id ? t.admin.gallery.confirm : t.admin.gallery.remove}
                </button>
              </span>
            </li>
          ))}
          {builtInGallery.map((g) => (
            <li key={g.id} className={styles.mediaItem} data-hidden={hidden.has(g.id) || undefined}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={g.src.src} alt="" loading="lazy" className={styles.mediaThumb} />
              <span className={styles.mediaCaption}>
                {g.caption} · {hidden.has(g.id) ? t.admin.gallery.hidden : t.admin.gallery.builtIn}
              </span>
              {hidden.has(g.id) ? (
                <button type="button" className={styles.linkBtn} onClick={() => restore(g.id)}>
                  {t.admin.gallery.restore}
                </button>
              ) : (
                <button type="button" className={styles.linkBtn} onClick={() => remove(g.id)}>
                  {confirming === g.id ? t.admin.gallery.confirm : t.admin.gallery.remove}
                </button>
              )}
            </li>
          ))}
          {data.uploads.length === 0 && <li className={styles.muted}>{t.admin.gallery.empty}</li>}
        </ul>
      )}
    </section>
  );
}
