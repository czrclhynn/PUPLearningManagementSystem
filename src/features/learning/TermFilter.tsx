import type { TermOption } from "./useTermFilter";

export function TermFilter({
  terms,
  value,
  onChange,
}: {
  terms: TermOption[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <label className="term-filter">
      <span>Term</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="all">All terms</option>
        {terms.map((term) => (
          <option key={term.id} value={term.id}>
            {term.name}
          </option>
        ))}
      </select>
    </label>
  );
}
