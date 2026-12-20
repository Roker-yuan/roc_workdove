// The same landscape is lit by the current theme. The paper dove is drawn
// independently of the background so its folds stay crisp on Retina displays.
export function Horizon() {
  return (
    <svg className="horizon" aria-hidden="true" viewBox="0 0 920 176" preserveAspectRatio="xMaxYMid slice">
      <defs>
        <linearGradient id="daylight" x2="0" y2="1">
          <stop stopColor="var(--sky)" />
          <stop offset=".72" stopColor="var(--mist)" />
          <stop offset="1" stopColor="var(--haze)" />
        </linearGradient>
        <linearGradient id="distance">
          <stop stopColor="var(--mist)" />
          <stop offset=".32" stopColor="var(--mist)" stopOpacity="1" />
          <stop offset=".64" stopColor="var(--mist)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="wing" x2=".8" y2="1">
          <stop stopColor="white" />
          <stop offset="1" stopColor="#d9eaff" />
        </linearGradient>
      </defs>
      <path fill="url(#daylight)" d="M0 0h920v176H0z" />
      <circle cx="656" cy="92" r="54" fill="#ffe4ab" opacity=".17" />
      <circle cx="656" cy="92" r="38" fill="#ffdfaa" />
      <g fill="white" opacity=".55">
        <path d="M382 54q12-8 33-7 24-26 57-4 22-6 37 5l41 6Z" />
        <path d="M821 77q24-9 46-7 32-26 64-6v13Z" />
      </g>
      <path
        fill="var(--ridge)"
        opacity=".33"
        d="M260 135l130-30 52 5 78-37 45 19 22-6 54 30 51-13 56-25 46 15 75-37 51 13v107H260Z"
      />
      <path fill="var(--ridge)" opacity=".54" d="M295 133l141-24 32 5 75-18 105 34 116-29 25 3 94-31 37 5v98H295Z" />
      <path fill="var(--water)" d="M265 125H920v51H265z" />
      <path d="M620 127h70l-53 4 39 2-49 3 42 1-30 4 24 1-13 8-17-8 13-4-29-3 29-4z" fill="#fff6db" opacity=".8" />
      <path d="M415 143h130m205-11h49m-230 20h59m70-13h38m-87 20h33" stroke="white" opacity=".56" />
      <path
        fill="var(--near)"
        opacity=".78"
        d="M270 97q55-15 137 15l48 5 81 16-133 10 210 33H270zm650-8-56 10-74 24-66 8 151 10-124 12-73 23h242Z"
      />
      <path fill="var(--near)" d="M920 131l-90 23 31 4-66 18h125Z" />
      <path fill="url(#distance)" d="M0 0h920v176H0z" />
      <path
        d="M340 126C435 138 524 11 559 53S462 97 542 60C597 34 629 105 733 68"
        stroke="var(--trail)"
        strokeWidth="1.5"
        strokeDasharray="4 6"
        strokeLinecap="round"
        fill="none"
      />
      <g transform="translate(731 14) rotate(-6 50 40)">
        <path d="M0 42l39 13 18-4L9 65l33-3 32-5 28-20-18-1-11 5L32 1l14 41Z" fill="#497cce" />
        <path d="M44 46L32 1l42 40-10 14Z" fill="#a5caf8" />
        <path d="M0 42l49 4 35-10 18 1-21 9-20 20-24-10Z" fill="url(#wing)" />
        <path d="M37 56L82 4 69 49Z" fill="white" />
        <path d="M37 56l32-7-8 17Z" fill="#82aff0" />
        <path d="M37 56L9 65l35-4Z" fill="#e3efff" />
      </g>
    </svg>
  );
}
