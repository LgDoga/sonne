interface AmbientBackgroundProps {
  state: "idle" | "generating" | "completed" | "error";
  variant: "dashboard" | "assistant";
}

export default function AmbientBackground({ state, variant }: AmbientBackgroundProps) {
  return (
    <div
      className={`sonne-ambient sonne-ambient--${variant} sonne-ambient--${state}`}
      aria-hidden="true"
    >
      <span className="sonne-ambient__glow sonne-ambient__glow--one" />
      <span className="sonne-ambient__glow sonne-ambient__glow--two" />
    </div>
  );
}
