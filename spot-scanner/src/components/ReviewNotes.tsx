/** Short "evidence" and "concerns" lists under the reasoning on the signal page. Renders nothing when both are empty. */
export default function ReviewNotes({ evidence, concerns }: { evidence: string[]; concerns: string[] }) {
  if (evidence.length === 0 && concerns.length === 0) return null;
  return (
    <div data-testid="review-notes" className="space-y-2">
      {evidence.length > 0 && (
        <div>
          <p className="font-medium text-up">الأدلة المعتمدة</p>
          <ul className="list-disc space-y-1 ps-5">{evidence.map((e, i) => <li key={`${i}-${e}`}>{e}</li>)}</ul>
        </div>
      )}
      {concerns.length > 0 && (
        <div>
          <p className="font-medium text-warn">مخاوف</p>
          <ul className="list-disc space-y-1 ps-5">{concerns.map((c, i) => <li key={`${i}-${c}`}>{c}</li>)}</ul>
        </div>
      )}
    </div>
  );
}