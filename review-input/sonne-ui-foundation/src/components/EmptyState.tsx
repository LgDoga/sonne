import SonneSphere from "./sonne-core/SonneSphere";

export default function EmptyState() {
  return (
    <div className="empty-state">
      <SonneSphere size="small" state="idle" />
      <h2>Чим можу допомогти?</h2>
      <p>Приватний локальний AI-простір для твоєї роботи та ідей.</p>
    </div>
  );
}
