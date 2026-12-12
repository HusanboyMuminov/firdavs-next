import type { StaticImageData } from "next/image";
import non from "@/assets/gallery/non.jpg";
import palov from "@/assets/gallery/palov.jpg";
import somsa from "@/assets/gallery/somsa.jpg";
import tovuq from "@/assets/gallery/tovuq.jpg";
import { photos } from "./photos";

/**
 * Gallery screen: the restaurant's own photos built into the site, plus photos
 * and videos an admin uploads in the admin panel (Gallery). An admin can also
 * hide any built-in photo there.
 */
export type GalleryItem =
  | { id: string; kind: "photo"; src: StaticImageData | string; thumb?: string; caption: string }
  | { id: string; kind: "video"; src: string; poster?: string; caption: string };

export const gallery: (GalleryItem & { src: StaticImageData })[] = [
  { id: "b-palov", kind: "photo", src: palov, caption: "Palov" },
  { id: "b-somsa", kind: "photo", src: somsa, caption: "Somsa" },
  { id: "b-non", kind: "photo", src: non, caption: "Tandir non" },
  { id: "b-tovuq", kind: "photo", src: tovuq, caption: "Qarsildoq tovuq" },
  { id: "b-qozon-kabob", kind: "photo", src: photos.qozonKabob.src, caption: "Qozon kabob" },
  { id: "b-tabaka", kind: "photo", src: photos.tabaka.src, caption: "Tabaka" },
  { id: "b-bifshteks", kind: "photo", src: photos.bifshteks.src, caption: "Bifshteks" },
  { id: "b-shorva", kind: "photo", src: photos.shorva.src, caption: "Shoʻrva" },
  { id: "b-ilik-shorva", kind: "photo", src: photos.ilikShorva.src, caption: "Ilik shoʻrva" },
  { id: "b-xonim", kind: "photo", src: photos.xonim.src, caption: "Xonim" },
  { id: "b-qovurdoq", kind: "photo", src: photos.qovurdoq.src, caption: "Qovurdoq" },
];

/** An uploaded item as the API returns it. */
export type UploadedMedia = {
  id: string;
  kind: "photo" | "video";
  src: string;
  thumb: string | null;
  caption: string;
};

export const uploadedToItem = (m: UploadedMedia): GalleryItem =>
  m.kind === "video"
    ? { id: m.id, kind: "video", src: m.src, caption: m.caption }
    : { id: m.id, kind: "photo", src: m.src, thumb: m.thumb ?? undefined, caption: m.caption };
