"use client";

import type { FocusEvent, KeyboardEvent } from "react";

const show = (target: Element) => { if (!target.closest(".save")) target.scrollIntoView({ block: "nearest" }); };
/** Browsers bring only the caret of a text area or date field into view and skip its scroll margin. Tab also moves inside a date field, without a focus event. A pointer press on a button must not move it. */
export const keepFocusInView = {
  onFocus: ({ target }: FocusEvent<Element>) => { if (target.matches(":focus-visible")) show(target); },
  onKeyUp: ({ key, target }: KeyboardEvent) => { if (key === "Tab" && target instanceof Element) show(target); },
};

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
