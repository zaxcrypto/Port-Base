import type { Metadata, Viewport } from "next";
import { Instrument_Sans } from "next/font/google";
import Script from "next/script";
import { Providers } from "@/components/providers";
import { BOOT_SPLASH_DEADLINE_MS } from "@/lib/boot-timing";
import { cn } from "@/lib/utils";
import "./globals.css";

const instrument = Instrument_Sans({ subsets: ["latin"], variable: "--font-instrument" });

const description = "Send USDC to anyone on X, GitHub, Discord or Telegram. Arc testnet.";

export const metadata: Metadata = {
  // Link previews need absolute image URLs: the site's own address, or localhost in development.
  metadataBase: new URL(process.env.BETTER_AUTH_URL ?? "http://localhost:3000"),
  title: "Fazer",
  description,
  openGraph: { siteName: "Fazer", title: "Fazer", description },
  twitter: { card: "summary_large_image", title: "Fazer", description },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f5f7" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0c11" },
  ],
};

/** Pages bring their own chrome: the site header on the landing page, the app shell elsewhere. */
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" data-palette="base-blue" suppressHydrationWarning className={cn("min-h-full bg-[#F7F8FA] dark:bg-[#0a0c11]", instrument.variable)}>
      <body className="min-h-full bg-[#F7F8FA] dark:bg-[#0a0c11]">
        {/* Theme seed for extension frames. Frames on other sites get partitioned storage, so the
            `theme` key next-themes reads at parse time is empty there and it falls back to light,
            stripping whatever the `?theme=` param applied - the white flash before the frame goes
            dark seconds into hydration. This raw script runs at parse time, before the next-themes
            script deeper in the body: it seeds the key the way the param asks, so every later read
            resolves the same theme. The write is confined to iframes; a direct visit keeps the
            visitor's own stored pick. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{var fsp=new URLSearchParams(location.search);var fq=fsp.get("theme");var fpal=fsp.get("palette");var inIf=window.top!==window.self;if((fq==="light"||fq==="dark")&&inIf){try{localStorage.setItem("theme",fq)}catch(se){}var fr=document.documentElement;fr.classList.remove("light","dark");fr.classList.add(fq);fr.style.colorScheme=fq}var validAll=["base-blue","cyan","purple","blue","red","green","brown","mono"];if(inIf&&validAll.indexOf(fpal)>=0){document.documentElement.setAttribute("data-palette",fpal)}else{var pm=null;try{pm=localStorage.getItem("fazer:network_mode")}catch(e){}var pk=pm==="testnet"?"fazer-palette-testnet-v1":"fazer-palette-mainnet-v1";var pd=pm==="testnet"?"cyan":"base-blue";var pv=null;try{pv=localStorage.getItem(pk)}catch(e){}if(pm==="testnet"&&(!pv||validAll.indexOf(pv)<0)){try{var plg=localStorage.getItem("fazer-palette-v3");if(plg&&validAll.indexOf(plg)>=0)pv=plg}catch(e){}}document.documentElement.setAttribute("data-palette",pv&&validAll.indexOf(pv)>=0?pv:pd)}}catch(e){}`,
          }}
        />
        {/* Telegram Mini App SDK: loaded only when actually inside Telegram WebView and never on
            isolated extension surfaces (/panel, /verify/*) so X/GitHub overlays don't wait on telegram.org. */}
        <Script id="tma-boot" strategy="beforeInteractive">
          {`try{var p=location.pathname;if(p!=="/panel"&&p.indexOf("/verify/")!==0){var w=window.Telegram&&window.Telegram.WebApp;var out=false;try{out=localStorage.getItem("fazer.tma.signedOut")==="1"||localStorage.getItem("fazer_explicit_logout")==="1"}catch(e){}var auth=function(){var tw=window.Telegram&&window.Telegram.WebApp;var sp=tw&&tw.initDataUnsafe&&tw.initDataUnsafe.start_param;return /^auth_[A-Za-z0-9_-]{43}$/.test(sp||"")||/startapp(?:=|%3D)auth_[A-Za-z0-9_-]{43}/.test(location.search+location.hash)};var boot=function(){if(!(out&&!auth())){document.documentElement.setAttribute("data-tma-boot","");setTimeout(function(){document.documentElement.removeAttribute("data-tma-boot")},${BOOT_SPLASH_DEADLINE_MS})}};var sig=!!(window.TelegramWebviewProxy||/[?&#](?:tgWebAppData|tgWebAppPlatform)=/.test(location.search+location.hash)||(w&&w.initData));if(w&&w.initData){boot()}else if(sig&&document.head){boot();var s=document.createElement("script");s.src="https://telegram.org/js/telegram-web-app.js";s.async=true;s.onload=function(){try{var tw=window.Telegram&&window.Telegram.WebApp;if(tw&&tw.initData)boot()}catch(e){}window.dispatchEvent(new Event("fazer:tma-sdk"))};document.head.appendChild(s)}}}catch(e){}`}
        </Script>
        {/* Inside the extension's frames the page runs edge to edge: this stamps fazer-ext-surface
            on the root before first paint, so the gutter and scrollbar suppression in globals.css
            applies to every screen the frame can reach - the lock screen, claim and refunds pages
            included, none of which carry the panel wrapper. The surface arrives as a query param;
            the sessionStorage guard (armed by /panel) covers bare in-frame navigations, gated on
            actually being inside an iframe so normal browsing is never affected. */}
        <Script id="fazer-ext-surface" strategy="beforeInteractive">
          {`try{
            var p=new URLSearchParams(location.search);
            if(/Android/i.test(navigator.userAgent||""))document.documentElement.setAttribute("data-android-webview","true");
            var s=p.get("surface");
            var active=location.pathname.startsWith("/verify/")||s==="extension"||s==="telegram"||s==="mcp"||s==="popup"||s==="float"||s==="sidepanel"||p.get("modal")==="1";
            if(!active&&window.top!==window.self){
              var r=null;try{r=sessionStorage.getItem("fazer-extension-surface")}catch(e){}
              active=r==="popup"||r==="float"||r==="sidepanel";
            }
            if(active){document.documentElement.classList.add("fazer-ext-surface");var t=p.get("theme");if(t==="light"||t==="dark"){var root=document.documentElement;root.classList.remove("light","dark");root.classList.add(t);root.style.colorScheme=t}var pal=p.get("palette");if(["base-blue","cyan","purple","blue","red","green","brown","mono"].indexOf(pal)>=0)document.documentElement.setAttribute("data-palette",pal)}
            else{
              var mode=null;try{mode=localStorage.getItem("fazer:network_mode")}catch(e){}
              var valid=["cyan","purple","blue","red","green","brown","mono"];
              var key="fazer-palette-testnet-v1",def="cyan";
              if(mode!=="testnet"){valid=["base-blue"].concat(valid);key="fazer-palette-mainnet-v1";def="base-blue"}
              var saved=null;try{saved=localStorage.getItem(key)}catch(e){}
              if(mode==="testnet"&&(!saved||valid.indexOf(saved)<0)){try{var lg=localStorage.getItem("fazer-palette-v3");if(lg&&valid.indexOf(lg)>=0)saved=lg}catch(e){}}
              document.documentElement.setAttribute("data-palette",saved&&valid.indexOf(saved)>=0?saved:def)
            }
          }catch(e){}`}
        </Script>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
