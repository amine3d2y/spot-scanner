export default function Placeholder({ title, phase, children }: { title: string; phase: string; children?: React.ReactNode }) {
  return (
    <section>
      <h1 className="text-xl font-semibold">{title}</h1>
      <div className="mt-4 rounded-lg border border-dashed border-line bg-panel p-6 text-sm text-mute">
        <p>تُبنى هذه الصفحة في {phase}.</p>
        {children}
      </div>
    </section>
  );
}
