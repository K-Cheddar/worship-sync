import type { SVGProps } from "react";

const OverlappingDisplaysIcon = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    {...props}
  >
    <rect x="2.5" y="3.5" width="13" height="10" rx="1.5" />
    <path d="M6.5 16.5h5m-2.5-3v3" />
    <rect x="8.5" y="8" width="13" height="10" rx="1.5" />
    <path d="M12.5 21h5m-2.5-3v3" />
  </svg>
);

export default OverlappingDisplaysIcon;
