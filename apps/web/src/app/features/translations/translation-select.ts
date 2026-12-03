import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { NbEvaIconsModule } from '@nebular/eva-icons';
import { NbIconModule } from '@nebular/theme';

export interface TranslationSelectOption {
  value: string;
  label: string;
  lang?: string;
}

let nextSelectId = 0;

@Component({
  selector: 'app-translation-select',
  imports: [NbIconModule, NbEvaIconsModule],
  template: `
    <div class="field">
      <label [attr.for]="controlId">{{ label() }}</label>
      <span class="control">
        <select
          #control
          [id]="controlId"
          [value]="value()"
          [disabled]="disabled()"
          (change)="choose(control)"
        >
          @for (option of options(); track option.value) {
            <option
              [value]="option.value"
              [selected]="option.value === value()"
              [attr.lang]="option.lang"
            >
              {{ option.label }}
            </option>
          }
        </select>
        <nb-icon icon="chevron-down-outline" pack="eva" aria-hidden="true" />
      </span>
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-inline-size: 0;
    }
    .field {
      display: grid;
      gap: 0.25rem;
      font-size: 0.8125rem;
      font-weight: 600;
    }
    .control {
      position: relative;
      display: block;
    }
    select {
      appearance: none;
      width: 100%;
      min-height: 2.75rem;
      padding: 0.5rem 2rem 0.5rem 0.65rem;
      border: 1px solid var(--text-hint-color);
      border-radius: 0.375rem;
      color: var(--text-basic-color);
      background: var(--background-basic-color-1);
      font: inherit;
    }
    select:focus-visible {
      outline: 2px solid #2645ae;
      outline-offset: 2px;
    }
    nb-icon {
      position: absolute;
      inset-inline-end: 0.625rem;
      inset-block-start: 50%;
      transform: translateY(-50%);
      width: 1rem;
      height: 1rem;
      pointer-events: none;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TranslationSelect {
  readonly label = input.required<string>();
  readonly options = input.required<readonly TranslationSelectOption[]>();
  readonly value = input('');
  readonly disabled = input(false);
  readonly chooseValue = output<string>();
  protected readonly controlId = 'translation-select-' + ++nextSelectId;

  protected choose(control: HTMLSelectElement): void {
    this.chooseValue.emit(control.value);
    control.value = this.value();
  }
}
