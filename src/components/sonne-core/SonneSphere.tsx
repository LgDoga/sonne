interface SonneSphereProps {
  size?: "small" | "large";
  state?: "idle" | "thinking" | "generating" | "completed" | "error";
}

export default function SonneSphere({ size = "large", state = "idle" }: SonneSphereProps) {
  return (
    <div
      className={`sonne-sphere sonne-sphere--${size} sonne-sphere--${state}`}
      role="img"
      aria-label={`Sonne Core: ${state}`}
    >
      <span className="sonne-sphere__body" />
      <span className="sonne-sphere__ring sonne-sphere__ring--one" />
      <span className="sonne-sphere__ring sonne-sphere__ring--two" />
      <span className="sonne-sphere__highlight" />
    </div>
  );
}
