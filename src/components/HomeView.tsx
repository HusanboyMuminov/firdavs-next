"use client";

import Image from "next/image";
import type { ReactNode } from "react";
import qrStand from "@/assets/firdavs-qr.jpg";
import qrInstagramMarket from "@/assets/qr/instagram-firdavs-market.png";
import qrInstagram from "@/assets/qr/instagram-firdavs-restaurant-1.png";
import qrTelegram from "@/assets/qr/telegram-firdavs-restaurant1.png";
import qrTelegramChannel from "@/assets/qr/telegram-firdavsrestourant.png";
import qrTikTok from "@/assets/qr/tiktok-firdavs-jeonju.png";
import qrWhatsApp from "@/assets/qr/whatsapp.png";
import { categories, dishById, dishes, dishesByCategory, type Dish } from "@/data/menu";
import { contactUrls, mapUrls, restaurant } from "@/data/restaurant";
import { priceLabel } from "@/lib/format";
import { isPlainClick, useApp } from "./AppContext";
import { AddToCartButton } from "./Cart";
import { FavoriteButton, otherNames } from "./DishCard";
import { DishImage, preloadDishPhoto } from "./DishImage";
import {
  ArrowIcon,
  InstagramIcon,
  MessageIcon,
  PhoneIcon,
  PinIcon,
  ScooterIcon,
  TelegramIcon,
  TikTokIcon,
  WhatsAppIcon,
} from "./icons";
import { OpenStatus } from "./OpenStatus";
import { MenuFooter, SectionHeading } from "./Sections";
import styles from "./HomeView.module.css";


export function HomeView() {
  const { t, lang, href, goTo } = useApp();

  return (
    <div className={styles.home}>
      <section className={styles.section} aria-labelledby="home-menu">
        <SectionHeading
          id="home-menu"
          title={t.nav.menu}
          action={
            <a
              href={href("menu")}
              className={styles.viewAll}
              onClick={(e) => {
                if (!isPlainClick(e)) return;
                e.preventDefault();
                goTo("menu");
              }}
            >
              {t.viewAll}
              <ArrowIcon size={16} />
            </a>
          }
        />
        <ul className={styles.tiles}>
          {categories.map((c, i) => {
            const wide = i === categories.length - 1 && categories.length % 2 === 1; // spans the row
            return (
              <li key={c.id}>
                <a
                  href={href("menu", c.id)}
                  className={styles.tile}
                  onClick={(e) => {
                    if (!isPlainClick(e)) return;
                    e.preventDefault();
                    goTo("menu", c.id);
                  }}
                >
                  <DishImage
                    photo={(dishById.get(c.cover ?? "") ?? dishesByCategory.get(c.id)?.find((d) => d.photo))?.photo}
                    alt=""
                    sizes={wide ? "(max-width: 520px) 92vw, 480px" : "(max-width: 520px) 46vw, 240px"}
                    eager={i < 4}
                    highPriority={i < 2}
                    className={styles.tileImage}
                  />
                  <span className={styles.tileText}>
                    <span className={styles.tileName}>{c.label[lang]}</span>
                    <span className={styles.tileCount}>{t.dishCount(dishesByCategory.get(c.id)?.length ?? 0)}</span>
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      </section>

      <section className={styles.section} aria-labelledby="home-featured">
        <SectionHeading id="home-featured" title={t.featured} />
        <ul className={styles.carousel}>
          {dishes.filter((d) => d.tags?.includes("featured")).map((dish) => (
            <li key={dish.id} className={styles.slide}>
              <SignatureCard dish={dish} />
            </li>
          ))}
        </ul>
      </section>

      <InfoTeaser />
      <MenuFooter />

      {/* The restaurant's QR table stand, served as-is (no re-compression) so the code stays crisp. */}
      <section className={styles.qr} aria-label="QR">
        <Image
          src={qrStand}
          alt={`${restaurant.name} QR`}
          unoptimized
          placeholder="blur"
          className={styles.qrImage}
        />
        <p className={styles.qrSlogan} lang="uz">
          FIRDAVS - ta’m va sifat manzili
        </p>
        <SocialLinks />
        <QrCodes />
      </section>
    </div>
  );
}

/** The restaurant's official accounts (the same links as in its QR codes). */
function SocialLinks() {
  const { t } = useApp();
  const urls = contactUrls();
  const links: { href: string; label: string; icon: ReactNode }[] = [];
  if (urls.telegram) links.push({ href: urls.telegram, label: t.info.telegram, icon: <TelegramIcon size={20} /> });
  if (urls.instagram[0]) links.push({ href: urls.instagram[0].url, label: t.info.instagram, icon: <InstagramIcon size={20} /> });
  if (urls.whatsapp) links.push({ href: urls.whatsapp, label: t.info.whatsapp, icon: <WhatsAppIcon size={20} /> });
  if (urls.tiktok) links.push({ href: urls.tiktok, label: "TikTok", icon: <TikTokIcon size={20} /> });
  links.push({ href: urls.sms, label: t.info.sms, icon: <MessageIcon size={20} /> });
  return (
    <ul className={styles.social}>
      {links.map((link) => (
        <li key={link.label}>
          <a
            href={link.href}
            className={styles.socialLink}
            {...(link.href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          >
            {link.icon}
            <span>{link.label}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** The six QR codes, as uploaded (served without re-compression so they stay scannable). */
const QR_CODES = [
  { image: qrWhatsApp, href: "https://wa.me/821032382555", label: "WhatsApp +82 10-3238-2555" },
  { image: qrTelegramChannel, href: "https://t.me/firdavsrestourant", label: "Telegram @firdavsrestourant" },
  { image: qrTelegram, href: "https://t.me/Firdavs_restaurant1", label: "Telegram @Firdavs_restaurant1" },
  { image: qrInstagram, href: "https://www.instagram.com/firdavs_restaurant_1", label: "Instagram @firdavs_restaurant_1" },
  { image: qrInstagramMarket, href: "https://www.instagram.com/firdavs_market", label: "Instagram @firdavs_market" },
  { image: qrTikTok, href: "https://www.tiktok.com/@firdavs_jeonju", label: "TikTok @firdavs_jeonju" },
];

function QrCodes() {
  return (
    <ul className={styles.qrGrid}>
      {QR_CODES.map((qr) => (
        <li key={qr.href}>
          <a href={qr.href} target="_blank" rel="noopener noreferrer" className={styles.qrCard} aria-label={qr.label}>
            <Image src={qr.image} alt={qr.label} unoptimized className={styles.qrCode} />
          </a>
        </li>
      ))}
    </ul>
  );
}

function SignatureCard({ dish }: { dish: Dish }) {
  const { lang, dishHref, openDish } = useApp();
  const [second, third] = otherNames(lang);
  const warm = () => preloadDishPhoto(dish.photo);
  return (
    <article className={styles.sig} onPointerDown={warm} onMouseEnter={warm} onFocus={warm}>
      <div className={styles.sigMedia}>
        <DishImage photo={dish.photo} alt="" sizes="(max-width: 520px) 70vw, 300px" className={styles.sigImage} />
        <span className={styles.sigAdd}>
          <AddToCartButton dishId={dish.id} variant="icon" />
        </span>
      </div>
      <div className={styles.sigBody}>
        <h3 className={styles.sigName} lang="uz">
          <a
            href={dishHref(dish.id)}
            className={styles.sigLink}
            onClick={(e) => {
              if (!isPlainClick(e)) return;
              e.preventDefault();
              openDish(dish.id);
            }}
          >
            {dish.name.uz}
          </a>
        </h3>
        <p className={styles.sigAlt} lang={second}>
          {dish.name[second]}
        </p>
        <p className={styles.sigAlt3} lang={third}>
          {dish.name[third]}
        </p>
        {dish.price !== null && <p className={styles.sigPrice}>{priceLabel(dish)}</p>}
      </div>
      <FavoriteButton dishId={dish.id} className={styles.sigFav} />
    </article>
  );
}

function InfoTeaser() {
  const { t, lang, href, goTo } = useApp();
  const maps = mapUrls();
  return (
    <section className={styles.teaser} aria-label={t.info.title}>
      {restaurant.hours && (
        <div className={styles.teaserTop}>
          <OpenStatus tone="light" />
        </div>
      )}
      <p className={styles.teaserRow}>
        <PinIcon size={18} />
        <span>{restaurant.address[lang]}</span>
      </p>
      {restaurant.delivery && (
        <p className={styles.teaserRow}>
          <ScooterIcon size={18} />
          <span>{t.info.deliveryNote}</span>
        </p>
      )}
      <div className={styles.teaserActions}>
        <a href={contactUrls().call} className={styles.primaryBtn}>
          <PhoneIcon size={18} />
          {t.info.call}
        </a>
        <a href={maps.naver} target="_blank" rel="noopener noreferrer" className={styles.secondaryBtn}>
          <PinIcon size={18} />
          {t.info.maps}
        </a>
      </div>
      <a
        href={`${href("info")}#chat`}
        className={styles.chatBtn}
        onClick={(e) => {
          if (!isPlainClick(e)) return;
          e.preventDefault();
          goTo("info");
          // The Info screen scrolls to the chat when the URL ends in #chat.
          window.history.replaceState(window.history.state, "", `${window.location.pathname}#chat`);
        }}
      >
        <MessageIcon size={18} />
        {t.chat.title}
      </a>
      <a
        href={href("info")}
        className={styles.teaserMore}
        onClick={(e) => {
          if (!isPlainClick(e)) return;
          e.preventDefault();
          goTo("info");
        }}
      >
        {t.moreInfo}
        <ArrowIcon size={16} />
      </a>
    </section>
  );
}
