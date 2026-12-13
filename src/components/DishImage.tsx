"use client";

import Image, { getImageProps } from "next/image";
import { useState } from "react";
import { preload } from "react-dom";
import type { Photo } from "@/data/photos";
import { imageLoader } from "@/lib/media-url";
import { StarMark } from "./Ornament";
import styles from "./DishImage.module.css";

type Props = {
  photo?: Photo;
  /** Empty string when the image is decorative (name is already in the text). */
  alt: string;
  sizes: string;
  eager?: boolean;
  highPriority?: boolean;
  className?: string;
};

/** `sizes` of the photo in the dish sheet (shared with the preloader below). */
export const SHEET_IMAGE_SIZES = "(max-width: 520px) 100vw, 520px";

const preloaded = new Set<string>();

/**
 * Starts loading a dish's sheet photo as soon as a finger touches (or a mouse
 * hovers) its card — the same URL the sheet will use, so the photo is usually
 * already there when the sheet opens. No API request is involved.
 */
export function preloadDishPhoto(photo?: Photo) {
  if (!photo || preloaded.has(photo.src.src)) return;
  preloaded.add(photo.src.src);
  try {
    const { props } = getImageProps({ src: photo.src, alt: "", fill: true, sizes: SHEET_IMAGE_SIZES, loader: imageLoader(photo.src.src) });
    preload(props.src, {
      as: "image",
      imageSrcSet: props.srcSet,
      imageSizes: props.sizes,
      fetchPriority: "high",
    });
  } catch {
    // preloading is only an optimisation
  }
}

/**
 * Dish photo with a graceful fallback: dishes without a photo — or a photo
 * that fails to load — show a branded ornament instead of a broken image.
 */
export function DishImage({
  photo,
  alt,
  sizes,
  eager,
  highPriority,
  className,
}: Props) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showPhoto = photo !== undefined && failedSrc !== photo.src.src;

  return (
    <div className={className ? `${styles.frame} ${className}` : styles.frame}>
      {showPhoto ? (
        <Image
          // A new <img> for every photo: reusing one would keep showing the
          // previous dish's picture until the next one has loaded.
          key={photo.src.src}
          src={photo.src}
          loader={imageLoader(photo.src.src)} // an uploaded photo in Cloudinary is resized by its CDN
          alt={alt}
          fill
          sizes={sizes}
          placeholder={photo.src.blurDataURL ? "blur" : "empty"} // uploaded photos have no blur preview
          loading={eager ? "eager" : "lazy"}
          fetchPriority={highPriority ? "high" : undefined}
          className={styles.img}
          onError={() => setFailedSrc(photo.src.src)}
        />
      ) : (
        <div
          className={styles.placeholder}
          role={alt ? "img" : undefined}
          aria-label={alt || undefined}
          aria-hidden={alt ? undefined : true}
        >
          <StarMark className={styles.placeholderStar} />
        </div>
      )}
    </div>
  );
}
