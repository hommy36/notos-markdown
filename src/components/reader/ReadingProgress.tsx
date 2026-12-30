export function ReadingProgress({ value }: { value: number }) {
  const clamped = Math.max(0, Math.min(1, value));
  return (
    <div className="notos-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clamped * 100)}>
      <div className="notos-progress-bar" style={{ width: clamped * 100 + '%' }} />
    </div>
  );
}
