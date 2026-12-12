"use client";

import type { ReactNode } from "react";
import { dishById } from "@/data/menu";
import { restaurant } from "@/data/restaurant";
import { useChatUnread } from "@/lib/chat-client";
import type { View } from "@/lib/routes";
import { isPlainClick, useApp } from "./AppContext";
import { GalleryIcon, HeartIcon, HomeIcon, InfoIcon, MenuIcon } from "./icons";
import styles from "./BottomNav.module.css";

export function BottomNav({ view }: { view: View }) {
  const { t, href, goTo, favorites } = useApp();
  const unreadReplies = useChatUnread(); // restaurant replies to the guest's messages (on the Info screen)

  const items: { id: View; label: string; icon: (active: boolean) => ReactNode; badge?: number }[] = [
    { id: "home", label: t.nav.home, icon: () => <HomeIcon size={23} /> },
    { id: "menu", label: t.nav.menu, icon: () => <MenuIcon size={23} /> },
    { id: "gallery", label: t.nav.gallery, icon: () => <GalleryIcon size={23} /> },
    {
      id: "favorites",
      label: t.nav.favorites,
      icon: (active) => <HeartIcon size={23} filled={active} />,
      badge: favorites.filter((id) => dishById.has(id)).length, // dishes still on the menu
    },
    { id: "info", label: t.nav.info, icon: () => <InfoIcon size={23} />, badge: unreadReplies },
  ];

  return (
    <nav className={styles.nav} aria-label={restaurant.name}>
      <ul className={styles.list}>
        {items.map((item) => {
          const active = view === item.id;
          return (
            <li key={item.id}>
              <a
                href={href(item.id)}
                className={styles.item}
                aria-current={active ? "page" : undefined}
                onClick={(e) => {
                  if (!isPlainClick(e)) return;
                  e.preventDefault();
                  goTo(item.id);
                }}
              >
                <span className={styles.icon}>
                  {item.icon(active)}
                  {item.badge ? (
                    <span className={styles.badge} aria-hidden="true">
                      {item.badge > 99 ? "99+" : item.badge}
                    </span>
                  ) : null}
                </span>
                <span className={styles.label}>{item.label}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
