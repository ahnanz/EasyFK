type IconProps = { size?: number; className?: string };

function base(props: IconProps) {
  return {
    width: props.size ?? 24,
    height: props.size ?? 24,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
    className: props.className,
  };
}

export function HomeIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="M4 11.5 12 4l8 7.5" /><path d="M6 10v9h12v-9" /><path d="M10 19v-5h4v5" /></svg>);
}
export function StudioIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="M5 7h14M5 12h14M5 17h14" /><circle cx="9" cy="7" r="2" /><circle cx="15" cy="12" r="2" /><circle cx="8" cy="17" r="2" /></svg>);
}
export function LiveIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="M3 12h4l2.5-6 4 12L16 12h5" /></svg>);
}
export function DisplayIcon(props: IconProps) {
  return (<svg {...base(props)}><rect x="3" y="5" width="18" height="12" rx="2" /><path d="M9 21h6M12 17v4" /></svg>);
}
export function DeviceIcon(props: IconProps) {
  return (<svg {...base(props)}><rect x="7" y="5" width="10" height="14" rx="2" /><path d="M11 9h2M11 15h2" /></svg>);
}
export function ChevronRightIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="m9 5 7 7-7 7" /></svg>);
}
export function CheckIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="m5 13 4 4L19 7" /></svg>);
}
export function XIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="M6 6l12 12M18 6 6 18" /></svg>);
}
export function TrashIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6" /></svg>);
}
export function PlusIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="M12 5v14M5 12h14" /></svg>);
}
export function RefreshIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="M20 12a8 8 0 1 1-2.34-5.66M20 3v5h-5" /></svg>);
}
export function PauseIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="M9 5v14M15 5v14" /></svg>);
}
export function PlayIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="M8 5v14l11-7z" /></svg>);
}
export function BluetoothIcon(props: IconProps) {
  return (<svg {...base(props)}><path d="m7 8 10 7-5 4V5l5 4L7 16" /></svg>);
}
export function RecordIcon(props: IconProps) {
  return (<svg {...base(props)} fill="currentColor" stroke="none"><circle cx="12" cy="12" r="6" /></svg>);
}
