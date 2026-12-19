/** Crisp Google Pay-style detailed QR viewfinder icon (4 corner brackets + 3 finder squares + 4x4 checkerboard). */
export function QrScanIcon({
  className,
  ...props
}: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
      {...props}
    >
      {/* 4 outer corner brackets */}
      <path
        d="M2.2 6.8V2.2H6.8M17.2 2.2H21.8V6.8M21.8 17.2V21.8H17.2M6.8 21.8H2.2V17.2"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      {/* 3 hollow QR finder squares */}
      <rect
        x="5.8"
        y="5.8"
        width="4.6"
        height="4.6"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <rect
        x="13.6"
        y="5.8"
        width="4.6"
        height="4.6"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      <rect
        x="5.8"
        y="13.6"
        width="4.6"
        height="4.6"
        stroke="currentColor"
        strokeWidth="1.65"
      />
      {/* Bottom-right detailed 4x4 checkerboard */}
      <rect x="12.9" y="12.9" width="1.45" height="1.45" fill="currentColor" />
      <rect x="15.8" y="12.9" width="1.45" height="1.45" fill="currentColor" />
      <rect x="14.35" y="14.35" width="1.45" height="1.45" fill="currentColor" />
      <rect x="17.25" y="14.35" width="1.45" height="1.45" fill="currentColor" />
      <rect x="12.9" y="15.8" width="1.45" height="1.45" fill="currentColor" />
      <rect x="15.8" y="15.8" width="1.45" height="1.45" fill="currentColor" />
      <rect x="14.35" y="17.25" width="1.45" height="1.45" fill="currentColor" />
      <rect x="17.25" y="17.25" width="1.45" height="1.45" fill="currentColor" />
    </svg>
  );
}
