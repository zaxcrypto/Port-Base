"use client";

import { motion } from "motion/react";
import { useId } from "react";
import { cn } from "@/lib/utils";
import { useReducedMotion } from "@/lib/use-reduced-motion";

/**
 * Fazer 3D Silver-White Faceted Blade Mark, pure code SVG component with individual
 * 3D facet paths (`facet-core`, `facet-top-bevel`, `facet-under-left`, `facet-top-front`,
 * `facet-inner-ridge`, `facet-spine-left`, `facet-lower-assembly`, `facet-mid-top`,
 * `facet-mid-under`, `facet-lower-fin`, `facet-lower-spine-shadow`) and transparent background.
 *
 * Built as a reference and interactive/animated 3D mark for the Sign-In page and hero surfaces.
 */
export function FazerLogo3D({
  className,
  animated = true,
}: {
  className?: string;
  animated?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const reduce = useReducedMotion();
  const shouldAnimate = animated && !reduce;

  const id = (name: string) => `${name}-${uid}`;

  return (
    <motion.div
      aria-hidden="true"
      className={cn("relative inline-flex items-center justify-center select-none", className)}
      style={{ perspective: "1000px", transformStyle: "preserve-3d" }}
      {...(shouldAnimate
        ? {
          animate: {
            y: [0, -12, 0],
            rotateX: [0, 6, -4, 0],
            rotateY: [0, -10, 8, 0],
            rotateZ: [0, -1.5, 1, 0],
          },
          transition: {
            duration: 7,
            repeat: Infinity,
            ease: "easeInOut",
          },
        }
        : {})}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="60 110 905 805"
        fill="none"
        className="size-full overflow-visible drop-shadow-[0_24px_38px_rgba(15,23,42,0.18)] dark:drop-shadow-[0_28px_48px_color-mix(in_srgb,var(--brand)_28%,transparent)]"
      >
        <defs>
          {/* Core Base Body: Porcelain White to Cool Silver Shadow */}
          <linearGradient id={id("silver-core")} x1="12%" y1="10%" x2="88%" y2="90%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="38%" stopColor="#F6F7FB" />
            <stop offset="72%" stopColor="#E1E4EE" />
            <stop offset="100%" stopColor="#C4C9DA" />
          </linearGradient>

          {/* Upper Wing Top Bevel: Pure Specular White Highlight */}
          <linearGradient id={id("silver-top-bevel")} x1="0%" y1="0%" x2="80%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="60%" stopColor="#FCFDFF" />
            <stop offset="100%" stopColor="#EDEFF6" />
          </linearGradient>

          {/* Upper Wing Left Underside Fold: Deep Sculpted Silver Shadow */}
          <linearGradient id={id("silver-under-left")} x1="10%" y1="0%" x2="90%" y2="100%">
            <stop offset="0%" stopColor="#B8BDD0" />
            <stop offset="45%" stopColor="#CDD2E2" />
            <stop offset="100%" stopColor="#DFE3EF" />
          </linearGradient>

          {/* Upper Wing Right Front Facet: Crisp White-to-Silver Plane */}
          <linearGradient id={id("silver-top-front")} x1="15%" y1="0%" x2="85%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="52%" stopColor="#F3F5FA" />
            <stop offset="100%" stopColor="#CFD4E4" />
          </linearGradient>

          {/* Main Left Spine Blade: Bright Lit Edge */}
          <linearGradient id={id("silver-spine-left")} x1="20%" y1="0%" x2="80%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="55%" stopColor="#F8F9FC" />
            <stop offset="100%" stopColor="#DCE0EC" />
          </linearGradient>

          {/* Main Spine Right Inner Bevel: Mid-Tone Silver Contrast */}
          <linearGradient id={id("silver-spine-inner")} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#D5DAE8" />
            <stop offset="50%" stopColor="#E4E7F1" />
            <stop offset="100%" stopColor="#B9C0D4" />
          </linearGradient>

          {/* Lower Crossbar Top Facet: Specular White */}
          <linearGradient id={id("silver-mid-top")} x1="0%" y1="0%" x2="75%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="65%" stopColor="#F9FAFD" />
            <stop offset="100%" stopColor="#E3E6F0" />
          </linearGradient>

          {/* Lower Crossbar Underside Bevel: Shaded Metallic Silver */}
          <linearGradient id={id("silver-mid-under")} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#C2C7D9" />
            <stop offset="55%" stopColor="#D4D9E7" />
            <stop offset="100%" stopColor="#AEB5CA" />
          </linearGradient>

          {/* Lower Tail Swept Facet: Soft Silver-White */}
          <linearGradient id={id("silver-foot")} x1="0%" y1="0%" x2="90%" y2="100%">
            <stop offset="0%" stopColor="#D2D7E6" />
            <stop offset="48%" stopColor="#EAECEF" />
            <stop offset="100%" stopColor="#F8F9FC" />
          </linearGradient>

          {/* Crisp Metallic Edge Stroke */}
          <linearGradient id={id("silver-edge")} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#A8B0C5" stopOpacity="0.65" />
            <stop offset="50%" stopColor="#C5CBD9" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#8E96AD" stopOpacity="0.7" />
          </linearGradient>
        </defs>

        {/* ================================================================= */}
        {/* UPPER BLADE ASSEMBLY                                              */}
        {/* ================================================================= */}
        <g id="fazer-upper-blade">
          {/* 1. Core Silhouette Base */}
          <path
            fill={`url(#${id("silver-core")})`}
            stroke={`url(#${id("silver-edge")})`}
            strokeWidth="1.25"
            strokeLinejoin="round"
            d="M79.5 130.5 L398.5 220.5 L945.5 203.0 L815.0 307.5 L428.0 388.0 L124.5 894.5 L295.0 361.5 L539.5 295.0 L272.5 318.0 Z"
          />

          {/* 2. Upper Wing Top Lit Bevel */}
          <path
            fill={`url(#${id("silver-top-bevel")})`}
            d="M79.5 130.5 L398.5 220.5 L945.5 203.0 L573.0 273.0 L273.5 268.0 Z"
          />

          {/* 3. Upper Wing Left Underside Shadow Fold */}
          <path
            fill={`url(#${id("silver-under-left")})`}
            d="M79.5 130.5 L273.5 268.0 L387.5 292.0 L539.5 295.0 L272.5 318.0 Z"
          />

          {/* 4. Upper Wing Right Front Facet */}
          <path
            fill={`url(#${id("silver-top-front")})`}
            d="M573.0 273.0 L945.5 203.0 L815.0 307.5 L428.0 388.0 L488.5 339.0 L664.0 299.0 Z"
          />

          {/* 5. Upper Inner Ridge Crease */}
          <path
            fill={`url(#${id("silver-spine-inner")})`}
            d="M295.0 361.5 L539.5 295.0 L573.0 273.0 L664.0 299.0 L488.5 339.0 L438.0 378.5 Z"
          />

          {/* 6. Main Left Spine Lit Blade */}
          <path
            fill={`url(#${id("silver-spine-left")})`}
            d="M295.0 361.5 L438.0 378.5 L212.5 745.0 L124.5 894.5 Z"
          />
        </g>

        {/* ================================================================= */}
        {/* LOWER BLADE ASSEMBLY                                              */}
        {/* ================================================================= */}
        <g id="fazer-lower-blade">
          {/* 7. Lower Crossbar & Tail Base */}
          <path
            fill={`url(#${id("silver-core")})`}
            stroke={`url(#${id("silver-edge")})`}
            strokeWidth="1.2"
            strokeLinejoin="round"
            d="M212.5 745.0 L443.5 432.5 L848.5 375.5 L704.5 491.5 L465.5 520.5 L646.5 552.5 L414.5 599.5 L124.5 894.5 Z"
          />

          {/* 8. Lower Crossbar Top Lit Facet */}
          <path
            fill={`url(#${id("silver-mid-top")})`}
            d="M443.5 432.5 L848.5 375.5 L716.0 462.5 L460.5 518.5 Z"
          />

          {/* 9. Lower Crossbar Underside Metallic Fold */}
          <path
            fill={`url(#${id("silver-mid-under")})`}
            d="M460.5 518.5 L716.0 462.5 L704.5 491.5 L465.5 520.5 Z"
          />

          {/* 10. Lower Tail Swept Fin */}
          <path
            fill={`url(#${id("silver-foot")})`}
            d="M402.0 562.5 L465.5 520.5 L646.5 552.5 L414.5 599.5 L212.5 745.0 Z"
          />

          {/* 11. Lower Spine Inner Shadow */}
          <path
            fill={`url(#${id("silver-spine-inner")})`}
            d="M212.5 745.0 L443.5 432.5 L460.5 518.5 L402.0 562.5 L124.5 894.5 Z"
          />
        </g>

        {/* Internal Facet Crease Highlights */}
        <g stroke={`url(#${id("silver-edge")})`} strokeWidth="0.9" strokeLinecap="round" opacity="0.7">
          <line x1="79.5" y1="130.5" x2="273.5" y2="268.0" />
          <line x1="273.5" y1="268.0" x2="539.5" y2="295.0" />
          <line x1="295.0" y1="361.5" x2="438.0" y2="378.5" />
          <line x1="573.0" y1="273.0" x2="664.0" y2="299.0" />
          <line x1="443.5" y1="432.5" x2="460.5" y2="518.5" />
          <line x1="460.5" y1="518.5" x2="716.0" y2="462.5" />
        </g>
      </svg>
    </motion.div>
  );
}

