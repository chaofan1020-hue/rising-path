import type { SVGProps } from 'react';

export function LiorvixMark({
  className = 'h-3.5 w-7',
  ...props
}: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 40 20"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M0 0h29a4 4 0 0 1 0 8H0V0z" />
      <path d="M40 20H11a4 4 0 0 1 0-8h29v8z" />
    </svg>
  );
}
