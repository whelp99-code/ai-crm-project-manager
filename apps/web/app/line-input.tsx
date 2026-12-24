"use client";

/** One line of text that wraps instead of hiding its end on a narrow screen. Enter still sends the form. */
export function LineInput({ id, required = false, maxLength, defaultValue, placeholder }: {
  readonly id: string; readonly required?: boolean; readonly maxLength: number;
  readonly defaultValue?: string | undefined; readonly placeholder?: string;
}) {
  return <textarea id={id} name={id} className="line-input" rows={1} required={required} maxLength={maxLength} defaultValue={defaultValue} placeholder={placeholder}
    onKeyDown={event => {
      if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }}
    onChange={event => { if (/[\r\n]/.test(event.target.value)) event.target.value = event.target.value.replace(/\s*[\r\n]+\s*/g, " "); }} />;
}
