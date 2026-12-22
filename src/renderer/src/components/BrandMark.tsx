export function BrandMark({ className = "brand-mark" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 100 100"
      aria-hidden="true"
      focusable="false"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect width="100" height="100" rx="23" fill="#0E674E" />
      <g transform="translate(50 53.5) scale(1.12) translate(-50 -50)">
        <rect x="24" y="62" width="52" height="13" rx="6.5" fill="#8FC6B3" />
        <rect x="29" y="25" width="10" height="33" rx="5" fill="#F7F4E9" />
        <rect x="45" y="18" width="10" height="40" rx="5" fill="#F0C477" />
        <rect x="61" y="26" width="10" height="32" rx="5" fill="#F7F4E9" />
      </g>
    </svg>
  );
}
