import { FAZER_BRAND_BLUE, FAZER_MARK_PATH } from "./brand.ts";
import { extensionUrl } from "./extension-context.ts";
import type { CallIslandState, OrbNotificationItem } from "./orb-notifications.ts";

export const MIKA_KEY = "fazerMikaV5";
export const MIKA_SIZE_KEY = "fazerMikaSize";
export function validMikaSize(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 60 && value <= 100;
}
export function mikaSize(value: unknown): number {
  return validMikaSize(value) ? value : 80;
}

type Pose = "idle" | "hover" | "phone" | "headset" | "receipt" | "sleep" | "ring";
type Side = "left" | "right";

// Atlas cells are 352 x 512, registered at (176,348) around a 96px sphere.
// Each pose occupies two rows. Alternate coin and sleep rows counter-reflect the lettering.
export function mikaFrame(pose: Pose, side: Side) {
  const flip = pose === "ring" ? side === "left" : side === "right";
  const index = { idle: 0, hover: 1, phone: 2, headset: 3, receipt: flip ? 5 : 4, sleep: flip ? 7 : 6, ring: 8 }[pose];
  return { flip, index };
}

export function mikaSide(x: number, width: number, previous: Side): Side {
  const dx = x - width / 2;
  return Math.abs(dx) <= Math.min(32, width * 0.06) ? previous : dx < 0 ? "left" : "right";
}

export function receiptEligible(item: OrbNotificationItem, now: number): boolean {
  const age = now - Date.parse(item.createdAt);
  return item.type === "payment" && item.category === "payment" &&
    item.title === "USDC Received" && item.assetSymbol === "USDC" &&
    !!item.id && !/^(push-|test-|synthetic)/.test(item.id) && age >= 0 && age <= 90_000;
}

export function callPose(state: CallIslandState): Pose {
  if (state.phase === "incoming") return "ring";
  if (state.phase === "ended") return "idle";
  return state.phase === "active" && state.startedAtMs !== null ? "headset" : "phone";
}

export const MIKA_STYLE = `
button[data-mika] .ring,button[data-mika] .eyes,button[data-mika] .pill {display:none}
button[data-mika][data-idle] {opacity:1}
button[data-mika] .orb {
  scale:var(--mika-fit,1)!important;background:${FAZER_BRAND_BLUE}; box-shadow:none; color:white; overflow:visible;
  animation:dots-float 4.7s steps(8) infinite;
}
button[data-mika="receipt"] .orb {animation:dots-hop .65s ease-out both}
button[data-mika="sleep"] .orb {animation:none}
.mika, .mika-mark {position:absolute;pointer-events:none;user-select:none;filter:none}
.mika-mark {width:58%;height:52%;left:21%;top:26%;fill:white}
.mika {
  width:366.667%;height:533.333%;left:-133.333%;top:-312.5%;
  image-rendering:auto;backface-visibility:hidden;background-size:200% 1800%;background-repeat:no-repeat;
  background-position:0 var(--first);transform-origin:50% 68%;
  animation:mika-life var(--pace,4.3s) steps(1,end) infinite;
}
/* Hit-test Mika's full silhouette generously so grabbing and dragging her body works reliably. */
.mika-body {
  position:absolute;inset:0;pointer-events:auto;touch-action:none;cursor:grab;
  clip-path:polygon(28% 5%,72% 5%,82% 28%,90% 56%,92% 84%,12% 84%,12% 52%,22% 26%);
}
button[data-mika="sleep"] .mika-body {
  clip-path:polygon(26% 30%,74% 30%,96% 56%,96% 85%,14% 85%,18% 56%);
}
button[data-dragging] .mika-body {cursor:grabbing}
button[data-mika] .orb::after {
  content:"";position:absolute;inset:0;border-radius:50%;pointer-events:auto;
}
/* Fly a copy of the existing pixel heart from Mika's face toward the page. */
button[data-kiss] .mika::after {
  content:"";position:absolute;inset:0;pointer-events:none;
  background-image:inherit;background-size:inherit;background-position:0 var(--first);
  clip-path:inset(22% 21% 70% 66%);
  transform-origin:73% 26%;animation:mika-kiss 920ms steps(12) both;
}
@keyframes mika-kiss {
  0% {transform:translate(-18%,6%) scale(.3);opacity:0}
  18% {transform:translate(-12%,3%) scale(.8);opacity:1}
  70% {transform:translate(9%,-8%) scale(1.3);opacity:1}
  100% {transform:translate(19%,-14%) scale(.8);opacity:0}
}
@media(prefers-reduced-motion:reduce){button[data-kiss] .mika::after{display:none}}
.mika[data-flip]{transform:scaleX(-1)}
.mika .ear{display:none;position:absolute;width:4.8%;height:2.8%;left:39.9%;top:24.1%;fill:white}
.mika[data-flip] .ear{transform:scaleX(-1)}
button[data-mika="headset"] .ear{display:block}
button[data-mika="hover"] .mika,button[data-mika="receipt"] .mika {animation:mika-lift .95s steps(1,end) both}
button[data-mika="ring"] .mika {animation:mika-ring 1.2s steps(1,end) infinite}
button[data-mika="headset"] .mika {animation:mika-ring 2.6s steps(1,end) infinite}
/* Mask the lettering in the first sleep frame before horizontal reflection. */
button[data-mika="sleep"] .mika {
  animation:none;
  clip-path:polygon(0 0,68% 0,68% 40.5%,100% 40.5%,100% 100%,0 100%);
}
button[data-mika="phone"] .mika {animation:mika-ring 3s steps(1,end) infinite}
button[data-mika][data-still] .mika, button[data-mika][data-still] .orb,
button[data-mika][data-quiet] .mika {animation:none}
@keyframes mika-life {
  0%,30%,57%,85%,100% {background-position:0 var(--first)}
  18%,72% {background-position:100% var(--first)}
  54% {background-position:0 var(--second)}
  79% {background-position:100% var(--second)}
}
@keyframes mika-ring {
  0%,40%,90%,100% {background-position:0 var(--first)}
  12%,63% {background-position:100% var(--first)}
  27% {background-position:0 var(--second)}
  75% {background-position:100% var(--second)}
}
@keyframes mika-lift {
  0%,100% {background-position:0 var(--first)}
  16%,72% {background-position:100% var(--first)}
  38% {background-position:100% var(--second)}
}
@media(prefers-reduced-motion:reduce){button[data-mika] .mika,button[data-mika] .orb{animation:none!important}}
`;

function mark(name: string) {
  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  icon.setAttribute("viewBox","145 184 735 656");
  icon.setAttribute("class",name);
  icon.setAttribute("aria-hidden","true");
  const path = document.createElementNS(ns,"path");
  path.setAttribute("d",FAZER_MARK_PATH);
  icon.append(path);
  return icon;
}

export function createMika(button: HTMLButtonElement, orb: HTMLElement, pill: HTMLElement) {
  const art = document.createElement("span");
  art.className = "mika";
  art.setAttribute("aria-hidden","true");
  const body = document.createElement("span");
  body.className = "mika-body";
  art.append(mark("ear"), body);
  const logo = mark("mika-mark");
  const seen = new Set<string>();
  let enabled = false;
  let side: Side = "right";
  let live: CallIslandState | null = null;
  let ring = false;
  let dim = false;
  let reaction: "hover" | "receipt" | "alert" | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let turn: Animation | undefined;
  let hovering = false;
  let initial = "";

  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    reaction = null;
    button.removeAttribute("data-kiss");
  }

  function draw() {
    if (!enabled) return;
    const pose = live ? callPose(live) : ring ? "ring" : reaction === "alert" ? "idle" :
      reaction ?? (dim ? "sleep" : "idle");
    const { index, flip } = mikaFrame(pose, side);
    const quiet = !!(live?.muted || live?.reconnecting);
    button.toggleAttribute("data-quiet", quiet);
    if (button.dataset.mika === pose && art.hasAttribute("data-flip") === flip) return;
    art.toggleAttribute("data-flip", flip);
    art.style.setProperty("--first", (2 * index * 100 / 17) + "%");
    art.style.setProperty("--second", ((2 * index + 1) * 100 / 17) + "%");
    button.dataset.mika = pose;
    if (pose === "idle") art.style.setProperty("--pace", (3.5 + Math.random()*1.6) + "s");
  }

  function react(next: NonNullable<typeof reaction>, ms: number) {
    if (!enabled || live || ring || document.hidden) return;
    if (reaction === "alert" || (reaction === "receipt" && next === "hover")) return;
    cancel();
    reaction = next;
    draw();
    timer = setTimeout(() => { cancel(); draw(); }, ms);
  }

  function visibility() {
    if (document.hidden) {
      cancel();
      turn?.cancel();
    }
    button.toggleAttribute("data-still",document.hidden);
    pill.toggleAttribute("data-still",document.hidden);
    draw();
  }

  return {
    get enabled() { return enabled; },
    body,
    kiss() {
      if (!enabled || live || ring || document.hidden || reaction === "alert" || reaction === "receipt") return;
      react("hover", 1050);
      button.setAttribute("data-kiss", "");
    },
    enable(value: boolean) {
      if (value === enabled) return;
      enabled = value;
      if (value) {
        const url = extensionUrl("mika.webp");
        if (!url) { enabled = false; return; }
        art.style.backgroundImage = "url(" + url + ")";
        orb.append(logo,art);
        pill.dataset.mika = "";
        document.addEventListener("visibilitychange",visibility);
        visibility();
      } else {
        document.removeEventListener("visibilitychange",visibility);
        cancel();
        turn?.cancel();
        hovering = false;
        art.remove();
        logo.remove();
        art.style.backgroundImage = "";
        delete button.dataset.mika;
        delete pill.dataset.mika;
        delete button.dataset.quiet;
        delete button.dataset.still;
        delete pill.dataset.still;
      }
    },
    place(cx: number, width: number) {
      if (!enabled) return;
      const next = mikaSide(cx,width,side);
      if (next === side) return;
      side = next;
      draw();
      if (!document.hidden && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        turn?.cancel();
        turn = art.animate([{scale:"0.92 1.02"},{scale:"1"}],{duration:150,easing:"steps(3)"});
      }
    },
    dim(value: boolean) { dim = value; draw(); },
    hover(value: boolean) {
      if (value && !hovering) react("hover",1100);
      hovering = value;
    },
    ring(value: boolean) { ring = value; if (ring) cancel(); draw(); },
    call(state: CallIslandState | null) {
      live = state;
      if (live) cancel();
      draw();
    },
    reset() { seen.clear(); cancel(); draw(); },
    notify(items: OrbNotificationItem[]) {
      if (!enabled) return;
      let received = false;
      for (const item of items) {
        if (!receiptEligible(item,Date.now()) || seen.has(item.id)) continue;
        seen.add(item.id);
        if (seen.size > 500) seen.delete(seen.values().next().value!);
        received = true;
      }
      if (items.some(i => i.type === "security" || i.category === "security")) react("alert",4500);
      else if (received) react("receipt",1750);
    },
    caller(_name: string, _avatar?: string | null) {
      // Keep Fazer's real avatar visible inside .notify-visual instead of overriding with a grey letter circle.
      if (initial !== "") initial = "";
      const visual = pill.querySelector<HTMLElement>(".notify-visual");
      if (visual && "initial" in visual.dataset) delete visual.dataset.initial;
    }
  };
}
