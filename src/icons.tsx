type P = { size?: number; className?: string };
const base = (size = 18) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const
});

export const IconFolder = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M3 7.5A2 2 0 0 1 5 5.5h3.6a2 2 0 0 1 1.5.7l.9 1.1H19a2 2 0 0 1 2 2v7.2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </svg>
);

export const IconLayers = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M12 3 3 7.6l9 4.6 9-4.6z" />
    <path d="M3 12.4l9 4.6 9-4.6" />
    <path d="M3 16.9l9 4.6 9-4.6" />
  </svg>
);

export const IconFilm = ({ size }: P) => (
  <svg {...base(size)}>
    <rect x="3" y="4.5" width="18" height="15" rx="2" />
    <path d="M7.5 4.5v15M16.5 4.5v15M3 12h18M3 8.2h4.5M3 15.8h4.5M16.5 8.2H21M16.5 15.8H21" />
  </svg>
);

export const IconCube = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M12 3 20 7.4v9.2L12 21l-8-4.4V7.4z" />
    <path d="M4 7.4 12 12l8-4.6M12 12v9" />
  </svg>
);

/** 互动影游：分叉的剧情线 */
export const IconBranch = ({ size }: P) => (
  <svg {...base(size)}>
    <circle cx="6" cy="5.5" r="2" />
    <circle cx="6" cy="18.5" r="2" />
    <circle cx="18" cy="9" r="2" />
    <path d="M6 7.5v9" />
    <path d="M8 12.5h4.5A3.5 3.5 0 0 0 16 9" />
    <path d="M18 11v2.5a3.5 3.5 0 0 1-3.5 3.5H8" />
  </svg>
);

export const IconFactory = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M3 20.5V10l6 3.6V10l6 3.6V6.5h6v14z" />
    <path d="M7 17h2M12 17h2M17 17h2" />
  </svg>
);

export const IconPlay = ({ size }: P) => (
  <svg {...base(size)} fill="currentColor" stroke="none">
    <path d="M8 5.6c0-.8.9-1.3 1.6-.9l8.2 5.4c.6.4.6 1.3 0 1.7l-8.2 5.4c-.7.4-1.6-.1-1.6-.9z" />
  </svg>
);

export const IconPlus = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconTrash = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M4 7h16M9.5 7V4.8h5V7M6.5 7l.9 12.2A1.8 1.8 0 0 0 9.2 21h5.6a1.8 1.8 0 0 0 1.8-1.8L17.5 7" />
  </svg>
);

export const IconCopy = ({ size }: P) => (
  <svg {...base(size)}>
    <rect x="8.5" y="8.5" width="12" height="12" rx="2" />
    <path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
  </svg>
);

export const IconUpload = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" />
    <path d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" />
  </svg>
);

export const IconSpark = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M12 3.5 13.7 9l5.5 1.7-5.5 1.7L12 18l-1.7-5.6L4.8 10.7 10.3 9z" />
    <path d="M18.5 16.5l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />
  </svg>
);

export const IconCamera = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M3 8.5A2 2 0 0 1 5 6.5h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <path d="M15 11.2l5.2-2.9a.6.6 0 0 1 .8.5v6.4a.6.6 0 0 1-.8.5L15 12.8z" />
  </svg>
);

export const IconX = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

export const IconDownload = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M12 4v11m0 0 4.5-4.5M12 15l-4.5-4.5" />
    <path d="M4 17v2.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V17" />
  </svg>
);

export const IconRefresh = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M20 12a8 8 0 1 1-2.3-5.6" />
    <path d="M20 4.5V9h-4.5" />
  </svg>
);

export const IconImage = ({ size }: P) => (
  <svg {...base(size)}>
    <rect x="3" y="4.5" width="18" height="15" rx="2" />
    <circle cx="8.6" cy="9.6" r="1.6" />
    <path d="M4 17.2l4.8-4.3 3.4 3 2.6-2.4 5.2 4.6" />
  </svg>
);

export const IconWand = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M4 20 14.5 9.5" />
    <path d="M13 8.5l2.5 2.5" />
    <path d="M17.5 3.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" />
    <path d="M7 4l.6 1.6L9.2 6l-1.6.6L7 8.2l-.6-1.6L4.8 6l1.6-.4z" />
  </svg>
);

export const IconClock = ({ size }: P) => (
  <svg {...base(size)}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </svg>
);

export const IconCheck = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M4.5 12.5l4.5 4.5 10-10" />
  </svg>
);

export const IconLock = ({ size }: P) => (
  <svg {...base(size)}>
    <rect x="4.5" y="10.5" width="15" height="9.5" rx="2" />
    <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
  </svg>
);

export const IconUnlock = ({ size }: P) => (
  <svg {...base(size)}>
    <rect x="4.5" y="10.5" width="15" height="9.5" rx="2" />
    <path d="M8 10.5V8a4 4 0 0 1 7.5-2" />
  </svg>
);

export const IconSearch = ({ size }: P) => (
  <svg {...base(size)}>
    <circle cx="10.5" cy="10.5" r="6" />
    <path d="M15 15l4.5 4.5" />
  </svg>
);

export const IconSettings = ({ size }: P) => (
  <svg {...base(size)}>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7" />
  </svg>
);

export const IconEye = ({ size }: P) => (
  <svg {...base(size)}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
    <circle cx="12" cy="12" r="2.6" />
  </svg>
);
