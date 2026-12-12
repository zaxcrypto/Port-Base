import React from "react";

/**
 * Converts an emoji character sequence into a lowercase hex unified string (e.g. "1f680" or "2764-fe0f").
 */
export function emojiToUnified(emoji: string): string {
  const codePoints: string[] = [];
  for (let i = 0; i < emoji.length; i++) {
    const code = emoji.codePointAt(i);
    if (code !== undefined) {
      codePoints.push(code.toString(16));
      if (code > 0xffff) {
        i++; // Surrogate pair skip
      }
    }
  }
  return codePoints.join("-").toLowerCase();
}

/**
 * Standard regex to match Unicode emojis, surrogate pairs, skin tones, ZWJ sequences, and variation selectors.
 */
const EMOJI_REGEX =
  /(?:\p{Regional_Indicator}{2}|\p{Emoji_Presentation}|\p{Emoji}\uFE0F|\p{Emoji_Modifier_Base}\p{Emoji_Modifier}?)(?:\u200D(?:\p{Regional_Indicator}{2}|\p{Emoji_Presentation}|\p{Emoji}\uFE0F|\p{Emoji_Modifier_Base}\p{Emoji_Modifier}?))*/gu;

/**
 * Parses a string containing emojis and text, replacing emojis with high-resolution Apple Emoji <img> tags.
 */
export function renderWithAppleEmoji(
  text: string,
  imgClassName: string = "inline-block size-[1.25em] align-[-0.2em] select-none pointer-events-none mx-[0.08em]"
): React.ReactNode {
  if (!text) return null;

  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  EMOJI_REGEX.lastIndex = 0;

  while ((match = EMOJI_REGEX.exec(text)) !== null) {
    // Add text preceding the emoji
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }

    const emojiChar = match[0];
    const unified = emojiToUnified(emojiChar);

    // Try without trailing -fe0f if standard single-character
    const primaryUnified = unified.replace(/-fe0f$/, "");

    parts.push(
      <img
        key={`${match.index}-${emojiChar}`}
        src={`/apple-emoji/${unified}.png`}
        alt={emojiChar}
        loading="lazy"
        draggable={false}
        className={imgClassName}
        onError={(e) => {
          // Fallback to strip -fe0f or fallback to character
          const target = e.currentTarget;
          if (!target.dataset.triedFallback && unified !== primaryUnified) {
            target.dataset.triedFallback = "true";
            target.src = `/apple-emoji/${primaryUnified}.png`;
          }
        }}
      />
    );

    lastIndex = match.index + emojiChar.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return parts.length > 0 ? parts : text;
}

/**
 * Component wrapper to easily render any string with crisp native Apple iOS Emojis.
 */
export function AppleEmojiText({
  text,
  className,
  emojiClassName,
}: {
  text?: string | null;
  className?: string;
  emojiClassName?: string;
}) {
  if (!text) return null;
  return <span className={className}>{renderWithAppleEmoji(text, emojiClassName)}</span>;
}
