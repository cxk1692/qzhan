// that a small light runs along. Same drawing as public/qz-icon.svg.
export function QzLogo({ size = 32 }: { size?: number }) {
  const still = typeof window === "undefined" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" focusable="false" style={{ flex: "none", display: "block" }}>
      <rect x="1" y="1" width="38" height="38" rx="10" fill="#16244F" />
      <circle cx="18.5" cy="18.5" r="9" fill="none" stroke="#fff" strokeWidth="3.4" />
      <path d="M20.5 21.5C23.6 25.4 27.6 28.6 34 28" fill="none" stroke="#C8A15A" strokeWidth="3.2" strokeLinecap="round" />
      {still ? null : (
        <path d="M20.5 21.5C23.6 25.4 27.6 28.6 34 28" fill="none" stroke="#F6ECD0" strokeWidth="3.2" strokeLinecap="round" strokeDasharray="3 40">
          <animate attributeName="stroke-dashoffset" from="3" to="-19" dur="2.6s" repeatCount="indefinite" />
        </path>
      )}
    </svg>
  );
}
