<script lang="ts">
  import type { PdfFormFilling } from "../lib/pdfFormFilling.svelte";

  /** The form fields on one rendered page, ready to be filled in. */
  interface Props {
    forms: PdfFormFilling;
    pageIndex: number;
    docId: string | null;
    /** The active tool works on the page below the form fields. */
    clickThrough: boolean;
  }

  let { forms, pageIndex, docId, clickThrough }: Props = $props();

  const fields = $derived(forms.onPage(pageIndex));
</script>

{#if fields.length > 0}
  <div
    data-testid="pdf-acroform-layer"
    class="pointer-events-none absolute inset-0 z-10"
  >
    {#each fields as field (field.id)}
      <div
        style={`left: ${field.rect.left * 100}%; top: ${field.rect.top * 100}%; width: ${field.rect.width * 100}%; height: ${field.rect.height * 100}%;`}
        class={`${clickThrough ? "pointer-events-none" : "pointer-events-auto"} absolute flex items-center`}
        onmousedown={(e) => {
          if (!clickThrough) e.stopPropagation();
        }}
        onclick={(e) => e.stopPropagation()}
        role="presentation"
      >
        {#if field.kind === "text"}
          {#if field.multiline}
            <textarea
              data-testid="pdf-form-field"
              data-field-id={field.id}
              data-field-name={field.name}
              data-field-kind="text"
              aria-label={field.name}
              disabled={field.readOnly}
              value={forms.shownText(field)}
              oninput={(e) => forms.type(field, (e.currentTarget as HTMLTextAreaElement).value)}
              onblur={() => forms.commit(field)}
              class="h-full w-full resize-none rounded-[2px] border border-blue-400/70 bg-white/95 px-1 py-0.5 text-xs text-zinc-900 outline-none focus:border-blue-600 focus:bg-white"
            ></textarea>
          {:else}
            <input
              type="text"
              data-testid="pdf-form-field"
              data-field-id={field.id}
              data-field-name={field.name}
              data-field-kind="text"
              aria-label={field.name}
              disabled={field.readOnly}
              value={forms.shownText(field)}
              oninput={(e) => forms.type(field, (e.currentTarget as HTMLInputElement).value)}
              onblur={() => forms.commit(field)}
              onkeydown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  forms.commit(field);
                }
              }}
              class="h-full w-full rounded-[2px] border border-blue-400/70 bg-white/95 px-1 text-xs text-zinc-900 outline-none focus:border-blue-600 focus:bg-white"
            />
          {/if}
        {:else if field.kind === "checkbox"}
          <input
            type="checkbox"
            data-testid="pdf-form-field"
            data-field-id={field.id}
            data-field-name={field.name}
            data-field-kind="checkbox"
            aria-label={field.name}
            disabled={field.readOnly}
            checked={field.checked}
            onchange={(e) =>
              forms.toggleCheckbox(field, (e.currentTarget as HTMLInputElement).checked)}
            class="h-full w-full cursor-pointer accent-blue-600"
          />
        {:else if field.kind === "radio"}
          <input
            type="radio"
            data-testid="pdf-form-field"
            data-field-id={field.id}
            data-field-name={field.name}
            data-field-kind="radio"
            name={`pdf-radio-${docId}-${field.name}`}
            value={field.exportValue}
            aria-label={`${field.name} ${field.exportValue}`}
            disabled={field.readOnly}
            checked={field.checked}
            onchange={() => forms.selectRadio(field)}
            class="h-full w-full cursor-pointer accent-blue-600"
          />
        {:else if field.kind === "select"}
          <select
            data-testid="pdf-form-field"
            data-field-id={field.id}
            data-field-name={field.name}
            data-field-kind="select"
            aria-label={field.name}
            disabled={field.readOnly}
            value={field.value}
            onchange={(e) =>
              forms.selectOption(field, (e.currentTarget as HTMLSelectElement).value)}
            class="h-full w-full rounded-[2px] border border-blue-400/70 bg-white/95 px-1 text-xs text-zinc-900 outline-none focus:border-blue-600 focus:bg-white"
          >
            {#each field.options as option (option)}
              <option value={option}>{option}</option>
            {/each}
          </select>
        {/if}
      </div>
    {/each}
  </div>
{/if}
