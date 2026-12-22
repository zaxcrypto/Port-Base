/** Scoped to the existing pinned row inside the closed notification portal. */
export const ISLAND_STYLE = `
.notify-pill[data-mika][data-layout="call"] {
  --fazer-surface-ink:white;--fazer-surface-muted:white;
  background:#101114;color:white;border:none;border-radius:999px;
  width:min(302px,var(--mika-room,302px));max-width:none;min-width:0;
  height:72px;gap:10px;padding:8px 14px;
  box-shadow:0 3px 10px #0002;
  transition:height 220ms ease,width 220ms cubic-bezier(.22,1,.36,1);
  direction:ltr; text-align:left;
}
.notify-pill[data-mika][data-layout="call"] .notify-visual {width:46px;height:46px}
.notify-pill[data-mika][data-layout="call"] .notify-label {
  position:relative;display:inline-block;width:fit-content;max-width:100%;
  overflow:hidden;overflow-x:clip;text-overflow:ellipsis;
  font-size:18px;font-weight:700;animation:none;transform:none;
}
.notify-pill[data-mika][data-layout="call"] .notify-label::after {
  content:"";position:absolute;inset:0;pointer-events:none;
  background-image:linear-gradient(
    100deg,
    transparent 20%,
    rgba(255,255,255,0.62) 50%,
    transparent 80%
  );
  transform:translateX(-100%);will-change:transform;
  animation:fazer-call-shimmer 1.8s linear infinite;
}
.notify-pill[data-mika][data-connected] .notify-label::after,
.notify-pill[data-mika][data-still] .notify-label::after {
  animation:none;display:none;
}
.notify-pill[data-mika][data-layout="call"] .notify-live-phone,
.notify-pill[data-mika][data-layout="call"] .notify-live-dots {display:none}
.notify-pill[data-mika][data-layout="call"] .notify-action {
  width:44px;height:44px;color:white;flex:none;
}
.notify-pill[data-mika] .notify-action svg {width:21px;height:21px}
.notify-pill[data-mika] .notify-action-decline {background:#fa343f}
.notify-pill[data-mika] .notify-action-accept {background:#00b652}
.notify-pill[data-mika] .notify-action:focus-visible {outline:2px solid white}
.notify-pill[data-mika][data-layout="call"][data-mode] .notify-live-status {display:flex;min-width:0}
.notify-pill[data-mika][data-layout="call"] .notify-live-time {
  color:white;font:400 14px/1.3 system-ui;font-variant-numeric:tabular-nums;
  text-overflow:ellipsis;white-space:nowrap;overflow:hidden;min-width:0
}
.notify-pill[data-mika][data-mode][data-layout="call"]:not([data-phase="incoming"]) {
  height:56px;width:min(284px,var(--mika-room,284px));padding:6px 9px;
}
.notify-pill[data-mika][data-mode]:not([data-phase="incoming"]) .notify-visual {width:38px;height:38px}
.notify-pill[data-mika][data-connected] .notify-copy {flex-direction:row;align-items:center;justify-content:flex-start;gap:8px}
.notify-pill[data-mika][data-connected] .notify-label {align-self:center;font-size:16px}
.notify-pill[data-mika][data-connected] .notify-live-status {flex:none}
.notify-pill[data-mika][data-connected] .notify-action-mute {background:transparent;width:62px}
.notify-pill[data-mika][data-connected] .notify-action-mute:not([data-muted]) svg {display:none}
.mika-wave {display:none}
.notify-pill[data-mika][data-connected] .notify-action-mute:not([data-muted]) .mika-wave {
  display:flex;align-items:center;gap:3px;height:24px
}
.mika-wave i {background:#0085ff;width:3px;border-radius:2px;height:100%;transform:scaleY(var(--level,.5));transition:transform 100ms}
.notify-pill[data-mika]:not([data-level]) .mika-wave i {animation:mika-audio .85s ease-in-out infinite alternate}
.notify-pill[data-mika][data-retrying] .mika-wave i {animation:none;transform:scaleY(.13)}
.notify-pill[data-mika][data-retrying] .notify-copy {flex-direction:column;gap:0;align-items:flex-start}
.notify-pill[data-mika][data-retrying] .notify-label {align-self:flex-start}
.notify-pill[data-mika][data-still] * {animation:none!important;transition:none!important}
@keyframes mika-audio {from{transform:scaleY(.2)}to{transform:scaleY(.92)}}
@media(max-width:440px){
  .notify-pill[data-mika][data-layout="call"] {gap:5px;padding-inline:6px}
  .notify-pill[data-mika][data-layout="call"] .notify-visual {width:30px;height:30px}
  .notify-pill[data-mika][data-layout="call"] .notify-label {font-size:14px}
  .notify-pill[data-mika][data-connected] .notify-copy {flex-direction:column;gap:0;align-items:flex-start}
  .notify-pill[data-mika][data-connected] .notify-label {align-self:flex-start}
  .notify-pill[data-mika][data-connected] .notify-action-mute {width:44px}
  .mika-wave i {width:2px}
}
@media(prefers-reduced-motion:reduce){
  .notify-pill[data-mika],.notify-pill[data-mika] * {animation:none!important;transition:none!important}
}
`;
