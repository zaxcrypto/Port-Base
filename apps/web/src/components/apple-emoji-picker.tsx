"use client";

import React, { useState, useRef, useEffect, useMemo } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Search, X, Smile, ThumbsUp, Heart, Dog, Rocket, Coffee } from "lucide-react";
import { cn } from "@/lib/utils";
import { emojiToUnified } from "./apple-emoji";

interface EmojiItem {
  emoji: string;
  name: string;
}

interface EmojiCategory {
  id: string;
  name: string;
  icon: React.ReactNode;
  emojis: EmojiItem[];
}

const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: "smileys",
    name: "Smileys & Emotion",
    icon: <Smile className="size-4" />,
    emojis: [
      { emoji: "😀", name: "grinning face" },
      { emoji: "😃", name: "grinning face with big eyes" },
      { emoji: "😄", name: "grinning face with smiling eyes" },
      { emoji: "😁", name: "beaming face with smiling eyes" },
      { emoji: "😆", name: "grinning squinting face" },
      { emoji: "😅", name: "grinning face with sweat" },
      { emoji: "🤣", name: "rolling on the floor laughing" },
      { emoji: "😂", name: "face with tears of joy" },
      { emoji: "🙂", name: "slightly smiling face" },
      { emoji: "🙃", name: "upside-down face" },
      { emoji: "😉", name: "winking face" },
      { emoji: "😊", name: "smiling face with smiling eyes" },
      { emoji: "😇", name: "smiling face with halo" },
      { emoji: "🥰", name: "smiling face with hearts" },
      { emoji: "😍", name: "smiling face with heart-eyes" },
      { emoji: "🤩", name: "star-struck" },
      { emoji: "😘", name: "face blowing a kiss" },
      { emoji: "😗", name: "kissing face" },
      { emoji: "😚", name: "kissing face with closed eyes" },
      { emoji: "😋", name: "face savoring food" },
      { emoji: "😛", name: "face with tongue" },
      { emoji: "😜", name: "winking face with tongue" },
      { emoji: "🤪", name: "zany face" },
      { emoji: "😝", name: "squinting face with tongue" },
      { emoji: "🤑", name: "money-mouth face" },
      { emoji: "🤗", name: "smiling face with open hands" },
      { emoji: "🤭", name: "face with hand over mouth" },
      { emoji: "🤫", name: "shushing face" },
      { emoji: "🤔", name: "thinking face" },
      { emoji: "🤐", name: "zipper-mouth face" },
      { emoji: "🤨", name: "face with raised eyebrow" },
      { emoji: "😐", name: "neutral face" },
      { emoji: "😑", name: "expressionless face" },
      { emoji: "😶", name: "face without mouth" },
      { emoji: "😏", name: "smirking face" },
      { emoji: "😒", name: "unamused face" },
      { emoji: "🙄", name: "face with rolling eyes" },
      { emoji: "😬", name: "grimacing face" },
      { emoji: "🤥", name: "lying face" },
      { emoji: "😌", name: "relieved face" },
      { emoji: "😔", name: "pensive face" },
      { emoji: "😪", name: "sleepy face" },
      { emoji: "🤤", name: "drooling face" },
      { emoji: "😴", name: "sleeping face" },
      { emoji: "😷", name: "face with medical mask" },
      { emoji: "🤒", name: "face with thermometer" },
      { emoji: "🤕", name: "face with head-bandage" },
      { emoji: "🤢", name: "nauseated face" },
      { emoji: "🤮", name: "face vomiting" },
      { emoji: "🤧", name: "sneezing face" },
      { emoji: "🥵", name: "hot face" },
      { emoji: "🥶", name: "cold face" },
      { emoji: "🥴", name: "woozy face" },
      { emoji: "😵", name: "knocked-out face" },
      { emoji: "🤯", name: "exploding head" },
      { emoji: "🤠", name: "cowboy hat face" },
      { emoji: "🥳", name: "partying face" },
      { emoji: "😎", name: "smiling face with sunglasses" },
      { emoji: "🤓", name: "nerd face" },
      { emoji: "🧐", name: "face with monocle" },
      { emoji: "😕", name: "confused face" },
      { emoji: "😟", name: "worried face" },
      { emoji: "🙁", name: "slightly frowning face" },
      { emoji: "☹️", name: "frowning face" },
      { emoji: "😮", name: "face with open mouth" },
      { emoji: "😯", name: "hushed face" },
      { emoji: "😲", name: "astonished face" },
      { emoji: "😳", name: "flushed face" },
      { emoji: "🥺", name: "pleading face" },
      { emoji: "😦", name: "frowning face with open mouth" },
      { emoji: "😧", name: "anguished face" },
      { emoji: "😨", name: "fearful face" },
      { emoji: "😰", name: "anxious face with sweat" },
      { emoji: "😥", name: "sad but relieved face" },
      { emoji: "😢", name: "crying face" },
      { emoji: "😭", name: "loudly crying face" },
      { emoji: "😱", name: "face screaming in fear" },
      { emoji: "😖", name: "confounded face" },
      { emoji: "😣", name: "persevering face" },
      { emoji: "😞", name: "disappointed face" },
      { emoji: "😓", name: "downcast face with sweat" },
      { emoji: "😩", name: "weary face" },
      { emoji: "😫", name: "tired face" },
      { emoji: "🥱", name: "yawning face" },
      { emoji: "😤", name: "face with steam from nose" },
      { emoji: "😡", name: "enraged face" },
      { emoji: "😠", name: "angry face" },
      { emoji: "🤬", name: "face with symbols on mouth cursing" },
      { emoji: "😈", name: "smiling face with horns" },
      { emoji: "👿", name: "angry face with horns" },
      { emoji: "💀", name: "skull" },
      { emoji: "☠️", name: "skull and crossbones" },
      { emoji: "💩", name: "pile of poo" },
      { emoji: "🤡", name: "clown face" },
      { emoji: "👹", name: "ogre" },
      { emoji: "👺", name: "goblin" },
      { emoji: "👻", name: "ghost" },
      { emoji: "👽", name: "alien" },
      { emoji: "👾", name: "alien monster" },
      { emoji: "🤖", name: "robot" },
    ],
  },
  {
    id: "gestures",
    name: "Hands & Gestures",
    icon: <ThumbsUp className="size-4" />,
    emojis: [
      { emoji: "👋", name: "waving hand" },
      { emoji: "🤚", name: "raised back of hand" },
      { emoji: "🖐️", name: "hand with fingers splayed" },
      { emoji: "✋", name: "raised hand" },
      { emoji: "🖖", name: "vulcan salute" },
      { emoji: "👌", name: "OK hand" },
      { emoji: "🤌", name: "pinched fingers" },
      { emoji: "🤏", name: "pinching hand" },
      { emoji: "✌️", name: "victory hand" },
      { emoji: "🤞", name: "crossed fingers" },
      { emoji: "🫰", name: "hand with index finger and thumb crossed" },
      { emoji: "🤟", name: "love-you gesture" },
      { emoji: "🤘", name: "sign of the horns" },
      { emoji: "🤙", name: "call me hand" },
      { emoji: "👈", name: "backhand index pointing left" },
      { emoji: "👉", name: "backhand index pointing right" },
      { emoji: "👆", name: "backhand index pointing up" },
      { emoji: "👇", name: "backhand index pointing down" },
      { emoji: "☝️", name: "index pointing up" },
      { emoji: "👍", name: "thumbs up" },
      { emoji: "👎", name: "thumbs down" },
      { emoji: "✊", name: "raised fist" },
      { emoji: "👊", name: "oncoming fist" },
      { emoji: "🤛", name: "left-facing fist" },
      { emoji: "🤜", name: "right-facing fist" },
      { emoji: "👏", name: "clapping hands" },
      { emoji: "🙌", name: "raising hands" },
      { emoji: "👐", name: "open hands" },
      { emoji: "🤲", name: "palms up together" },
      { emoji: "🤝", name: "handshake" },
      { emoji: "🙏", name: "folded hands" },
      { emoji: "✍️", name: "writing hand" },
      { emoji: "💪", name: "flexed biceps" },
      { emoji: "🦾", name: "mechanical arm" },
    ],
  },
  {
    id: "hearts",
    name: "Hearts & Love",
    icon: <Heart className="size-4" />,
    emojis: [
      { emoji: "❤️", name: "red heart" },
      { emoji: "🧡", name: "orange heart" },
      { emoji: "💛", name: "yellow heart" },
      { emoji: "💚", name: "green heart" },
      { emoji: "💙", name: "blue heart" },
      { emoji: "💜", name: "purple heart" },
      { emoji: "🖤", name: "black heart" },
      { emoji: "🤍", name: "white heart" },
      { emoji: "🤎", name: "brown heart" },
      { emoji: "💔", name: "broken heart" },
      { emoji: "❤️‍🔥", name: "heart on fire" },
      { emoji: "❤️‍🩹", name: "mending heart" },
      { emoji: "💕", name: "two hearts" },
      { emoji: "💞", name: "revolving hearts" },
      { emoji: "💓", name: "beating heart" },
      { emoji: "💗", name: "growing heart" },
      { emoji: "💖", name: "sparkling heart" },
      { emoji: "💘", name: "heart with arrow" },
      { emoji: "💝", name: "heart with ribbon" },
      { emoji: "💟", name: "heart decoration" },
      { emoji: "💌", name: "love letter" },
      { emoji: "💋", name: "kiss mark" },
      { emoji: "🫦", name: "biting lip" },
      { emoji: "😘", name: "face blowing a kiss" },
      { emoji: "😚", name: "kissing face with closed eyes" },
      { emoji: "😙", name: "kissing face with smiling eyes" },
      { emoji: "😗", name: "kissing face" },
      { emoji: "🥰", name: "smiling face with hearts" },
      { emoji: "😍", name: "smiling face with heart-eyes" },
      { emoji: "😻", name: "smiling cat with heart-eyes" },
      { emoji: "😽", name: "kissing cat" },
      { emoji: "👩‍❤️‍💋‍👨", name: "kiss woman man" },
      { emoji: "👨‍❤️‍💋‍👨", name: "kiss man man" },
      { emoji: "👩‍❤️‍💋‍👩", name: "kiss woman woman" },
      { emoji: "👩‍❤️‍👨", name: "couple with heart woman man" },
      { emoji: "👨‍❤️‍👨", name: "couple with heart man man" },
      { emoji: "👩‍❤️‍👩", name: "couple with heart woman woman" },
      { emoji: "🫂", name: "people hugging" },
      { emoji: "🌹", name: "rose" },
      { emoji: "🥀", name: "wilted flower" },
      { emoji: "💐", name: "bouquet" },
      { emoji: "💍", name: "ring" },
      { emoji: "💒", name: "wedding" },
      { emoji: "🏩", name: "love hotel" },
    ],
  },
  {
    id: "animals",
    name: "Animals & Pets",
    icon: <Dog className="size-4" />,
    emojis: [
      { emoji: "🐶", name: "dog face" },
      { emoji: "🐕", name: "dog" },
      { emoji: "🦮", name: "guide dog" },
      { emoji: "🐩", name: "poodle" },
      { emoji: "🐱", name: "cat face" },
      { emoji: "🐈", name: "cat" },
      { emoji: "🦁", name: "lion" },
      { emoji: "🐯", name: "tiger face" },
      { emoji: "🐅", name: "tiger" },
      { emoji: "🐆", name: "leopard" },
      { emoji: "🐴", name: "horse face" },
      { emoji: "🐎", name: "horse" },
      { emoji: "🦄", name: "unicorn" },
      { emoji: "🐮", name: "cow face" },
      { emoji: "🐂", name: "ox" },
      { emoji: "🐃", name: "water buffalo" },
      { emoji: "🐄", name: "cow" },
      { emoji: "🐷", name: "pig face" },
      { emoji: "🐖", name: "pig" },
      { emoji: "🐗", name: "boar" },
      { emoji: "🐽", name: "pig nose" },
      { emoji: "🐏", name: "ram" },
      { emoji: "🐑", name: "ewe" },
      { emoji: "🐐", name: "goat" },
      { emoji: "🐪", name: "camel" },
      { emoji: "🐫", name: "two-hump camel" },
      { emoji: "🦙", name: "llama" },
      { emoji: "🦒", name: "giraffe" },
      { emoji: "🐘", name: "elephant" },
      { emoji: "🦣", name: "mammoth" },
      { emoji: "🦏", name: "rhinoceros" },
      { emoji: "🦛", name: "hippopotamus" },
      { emoji: "🐭", name: "mouse face" },
      { emoji: "🐁", name: "mouse" },
      { emoji: "🐀", name: "rat" },
      { emoji: "🐹", name: "hamster" },
      { emoji: "🐰", name: "rabbit face" },
      { emoji: "🐇", name: "rabbit" },
      { emoji: "🐿️", name: "chipmunk" },
      { emoji: "🦫", name: "beaver" },
      { emoji: "🦔", name: "hedgehog" },
      { emoji: "🦇", name: "bat" },
      { emoji: "🐻", name: "bear" },
      { emoji: "🐻‍❄️", name: "polar bear" },
      { emoji: "🐨", name: "koala" },
      { emoji: "🐼", name: "panda" },
      { emoji: "🦥", name: "sloth" },
      { emoji: "🦦", name: "otter" },
      { emoji: "🦨", name: "skunk" },
      { emoji: "🦘", name: "kangaroo" },
      { emoji: "🦡", name: "badger" },
      { emoji: "🐾", name: "paw prints" },
      { emoji: "🦃", name: "turkey" },
      { emoji: "🐔", name: "chicken" },
      { emoji: "🐓", name: "rooster" },
      { emoji: "🐣", name: "hatching chick" },
      { emoji: "🐤", name: "baby chick" },
      { emoji: "🐥", name: "front-facing baby chick" },
      { emoji: "🐦", name: "bird" },
      { emoji: "🐧", name: "penguin" },
      { emoji: "🕊️", name: "dove" },
      { emoji: "🦅", name: "eagle" },
      { emoji: "🦆", name: "duck" },
      { emoji: "🦢", name: "swan" },
      { emoji: "🦉", name: "owl" },
      { emoji: "🦤", name: "dodo" },
      { emoji: "🪶", name: "feather" },
      { emoji: "🦩", name: "flamingo" },
      { emoji: "🦚", name: "peacock" },
      { emoji: "🦜", name: "parrot" },
      { emoji: "🐸", name: "frog" },
      { emoji: "🐊", name: "crocodile" },
      { emoji: "🐢", name: "turtle" },
      { emoji: "🦎", name: "lizard" },
      { emoji: "🐍", name: "snake" },
      { emoji: "🐲", name: "dragon face" },
      { emoji: "🐉", name: "dragon" },
      { emoji: "🦕", name: "sauropod" },
      { emoji: "🦖", name: "T-Rex" },
      { emoji: "🐳", name: "spouting whale" },
      { emoji: "🐋", name: "whale" },
      { emoji: "🐬", name: "dolphin" },
      { emoji: "🦭", name: "seal" },
      { emoji: "🐟", name: "fish" },
      { emoji: "🐠", name: "tropical fish" },
      { emoji: "🐡", name: "blowfish" },
      { emoji: "🦈", name: "shark" },
      { emoji: "🐙", name: "octopus" },
      { emoji: "🐚", name: "spiral shell" },
      { emoji: "🐌", name: "snail" },
      { emoji: "🦋", name: "butterfly" },
      { emoji: "🐛", name: "bug" },
      { emoji: "🐜", name: "ant" },
      { emoji: "🐝", name: "honeybee" },
      { emoji: "🪲", name: "beetle" },
      { emoji: "🐞", name: "lady beetle" },
      { emoji: "🦗", name: "cricket" },
      { emoji: "🪳", name: "cockroach" },
      { emoji: "🕷️", name: "spider" },
      { emoji: "🕸️", name: "spider web" },
      { emoji: "🦂", name: "scorpion" },
      { emoji: "🦟", name: "mosquito" },
    ],
  },
  {
    id: "crypto",
    name: "Web3 & Money",
    icon: <Rocket className="size-4" />,
    emojis: [
      { emoji: "🚀", name: "rocket" },
      { emoji: "💎", name: "gem stone" },
      { emoji: "🌕", name: "full moon" },
      { emoji: "💰", name: "money bag" },
      { emoji: "💵", name: "dollar banknote" },
      { emoji: "💸", name: "money with wings" },
      { emoji: "💳", name: "credit card" },
      { emoji: "🪙", name: "coin" },
      { emoji: "📈", name: "chart increasing" },
      { emoji: "📉", name: "chart decreasing" },
      { emoji: "📊", name: "bar chart" },
      { emoji: "🏦", name: "bank" },
      { emoji: "⚡", name: "high voltage" },
      { emoji: "🔥", name: "fire" },
      { emoji: "✨", name: "sparkles" },
      { emoji: "⭐", name: "star" },
      { emoji: "🌟", name: "glowing star" },
      { emoji: "💫", name: "dizzy" },
      { emoji: "🎯", name: "bullseye" },
      { emoji: "🏆", name: "trophy" },
      { emoji: "🥇", name: "1st place medal" },
      { emoji: "👑", name: "crown" },
      { emoji: "🔒", name: "locked" },
      { emoji: "🔑", name: "key" },
      { emoji: "🛡️", name: "shield" },
      { emoji: "💻", name: "laptop" },
      { emoji: "🌐", name: "globe with meridians" },
    ],
  },
  {
    id: "objects",
    name: "Objects & Food",
    icon: <Coffee className="size-4" />,
    emojis: [
      { emoji: "☕", name: "hot beverage" },
      { emoji: "🍵", name: "teacup without handle" },
      { emoji: "🍺", name: "beer mug" },
      { emoji: "🍻", name: "clinking beer mugs" },
      { emoji: "🍷", name: "wine glass" },
      { emoji: "🍾", name: "bottle with popping cork" },
      { emoji: "🍕", name: "pizza" },
      { emoji: "🍔", name: "hamburger" },
      { emoji: "🍟", name: "french fries" },
      { emoji: "🌮", name: "taco" },
      { emoji: "🍣", name: "sushi" },
      { emoji: "🍩", name: "doughnut" },
      { emoji: "🍪", name: "cookie" },
      { emoji: "🎂", name: "birthday cake" },
      { emoji: "🎉", name: "party popper" },
      { emoji: "🎊", name: "confetti ball" },
      { emoji: "🎁", name: "wrapped gift" },
      { emoji: "🎈", name: "balloon" },
      { emoji: "🔮", name: "crystal ball" },
      { emoji: "💡", name: "light bulb" },
      { emoji: "📱", name: "mobile phone" },
      { emoji: "🔔", name: "bell" },
      { emoji: "⏳", name: "hourglass not done" },
      { emoji: "⌛", name: "hourglass done" },
    ],
  },
];

interface AppleEmojiPickerProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectEmoji: (emoji: string) => void;
  className?: string;
}

export function AppleEmojiPicker({
  isOpen,
  onClose,
  onSelectEmoji,
  className,
}: AppleEmojiPickerProps) {
  const [activeTab, setActiveTab] = useState<string>("smileys");
  const [searchQuery, setSearchQuery] = useState("");
  const pickerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Close on Escape or click outside
  useEffect(() => {
    if (!isOpen) return;

    function handleClickOutside(event: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        onClose();
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  // Filter emojis based on search
  const filteredEmojis = useMemo(() => {
    if (!searchQuery.trim()) return null;
    const q = searchQuery.toLowerCase().trim();
    const matches: EmojiItem[] = [];

    for (const cat of EMOJI_CATEGORIES) {
      for (const item of cat.emojis) {
        if (item.name.toLowerCase().includes(q)) {
          matches.push(item);
        }
      }
    }
    return matches;
  }, [searchQuery]);

  const activeCategory = useMemo(() => {
    return EMOJI_CATEGORIES.find((c) => c.id === activeTab) || EMOJI_CATEGORIES[0];
  }, [activeTab]);

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          ref={pickerRef}
          initial={{ opacity: 0, scale: 0.94, y: 8 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.94, y: 8 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          className={cn(
            "absolute z-50 flex flex-col w-[320px] sm:w-[360px] h-[380px] rounded-2xl bg-card/95 backdrop-blur-xl border border-border shadow-2xl overflow-hidden select-none",
            className
          )}
        >
          {/* Header & Clean Search (Removed unnecessary titles & star icons as requested) */}
          <div className="p-2.5 pb-2 border-b border-border/70 shrink-0">
            <div className="relative flex items-center">
              <Search className="absolute left-2.5 size-3.5 text-muted-foreground pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                placeholder="Search emojis..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-8 pl-8 pr-7 rounded-xl bg-muted/60 dark:bg-muted/40 border border-border/80 text-[12px] text-foreground placeholder:text-muted-foreground outline-none focus:border-foreground/30 focus:bg-card transition-all"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 text-muted-foreground hover:text-foreground p-0.5"
                >
                  <X className="size-3" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className="absolute right-1.5 size-6 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                  title="Close"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Emoji Grid / Content */}
          <div className="flex-1 overflow-y-auto p-3 overscroll-contain thin-scrollbar">
            {filteredEmojis ? (
              // Search Results
              <div>
                <div className="text-[11px] font-medium text-muted-foreground mb-2 px-1">
                  Results ({filteredEmojis.length})
                </div>
                {filteredEmojis.length === 0 ? (
                  <div className="py-12 text-center text-[12px] text-muted-foreground">
                    No matching emojis found
                  </div>
                ) : (
                  <div className="grid grid-cols-7 sm:grid-cols-8 gap-1">
                    {filteredEmojis.map((item, idx) => {
                      const unified = emojiToUnified(item.emoji);
                      return (
                        <button
                          key={`${item.emoji}-${idx}`}
                          type="button"
                          onClick={() => onSelectEmoji(item.emoji)}
                          title={item.name}
                          className="size-9 rounded-xl flex items-center justify-center hover:bg-muted/80 active:scale-90 transition-all cursor-pointer group"
                        >
                          <img
                            src={`/apple-emoji/${unified}.png`}
                            alt={item.emoji}
                            className="size-6 object-contain pointer-events-none group-hover:scale-115 transition-transform"
                            loading="lazy"
                            onError={(e) => {
                              const el = e.currentTarget;
                              if (unified.includes("-fe0f")) {
                                el.src = `/apple-emoji/${unified.replace("-fe0f", "")}.png`;
                              }
                            }}
                          />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              // Category View
              <div>
                <div className="text-[11.5px] font-semibold text-foreground/80 mb-2 px-1 tracking-tight">
                  {activeCategory.name}
                </div>
                <div className="grid grid-cols-7 sm:grid-cols-8 gap-1">
                  {activeCategory.emojis.map((item, idx) => {
                    const unified = emojiToUnified(item.emoji);
                    return (
                      <button
                        key={`${item.emoji}-${idx}`}
                        type="button"
                        onClick={() => onSelectEmoji(item.emoji)}
                        title={item.name}
                        className="size-9 rounded-xl flex items-center justify-center hover:bg-muted/80 active:scale-90 transition-all cursor-pointer group"
                      >
                        <img
                          src={`/apple-emoji/${unified}.png`}
                          alt={item.emoji}
                          className="size-6 object-contain pointer-events-none group-hover:scale-115 transition-transform"
                          loading="lazy"
                          onError={(e) => {
                            const el = e.currentTarget;
                            if (unified.includes("-fe0f")) {
                              el.src = `/apple-emoji/${unified.replace("-fe0f", "")}.png`;
                            }
                          }}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Category Selector Bar (WhatsApp / Telegram style) */}
          <div className="h-10 px-2 border-t fazer-hairline bg-muted/40 flex items-center justify-around shrink-0">
            {EMOJI_CATEGORIES.map((cat) => {
              const isActive = activeTab === cat.id && !searchQuery;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(cat.id);
                    setSearchQuery("");
                  }}
                  title={cat.name}
                  className={cn(
                    "flex-1 h-8 rounded-lg flex items-center justify-center transition-all cursor-pointer",
                    isActive
                      ? "text-[#0066ff] dark:text-[#388bfd] bg-card shadow-xs font-medium"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
                  )}
                >
                  {cat.icon}
                </button>
              );
            })}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
