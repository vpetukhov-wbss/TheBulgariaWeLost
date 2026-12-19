import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { INTERFACE_LOCALE_CODE } from '../../api/generated/models/interface-locale-code-array';
import { InterfaceLocaleStore } from './interface-locale.store';
import { TranslatePipe } from './translate.pipe';

@Component({
  selector: 'app-site-locale-picker',
  imports: [TranslatePipe],
  template: `
    <label class="picker">
      <span>{{ 'Език на сайта' | t }}</span>
      <select #language [disabled]="locale.switching()" (change)="choose(language)">
        @for (option of options; track option.code) {
          <option
            [value]="option.code"
            [attr.lang]="option.code"
            [selected]="option.code === locale.locale()"
          >
            {{ option.name }}
          </option>
        }
      </select>
    </label>
    @if (locale.error(); as error) {
      <div class="feedback" role="status">
        {{
          (error === 'catalog' ? 'Езикът не можа да се зареди.' : 'Езикът не можа да се запази.')
            | t
        }}
        <button type="button" (click)="locale.retry()">{{ 'Опитай отново' | t }}</button>
      </div>
    }
  `,
  styles: `
    :host(.portal-language) {
      margin-inline-start: auto;
    }
    @media (max-width: 26rem) {
      :host(.portal-language) .picker > span {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
      }
    }
    .picker {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      font-size: 0.875rem;
    }
    select,
    button {
      font: inherit;
      color: var(--text-basic-color);
      background: var(--background-basic-color-1);
    }
    select {
      border: 1px solid var(--text-hint-color);
      border-radius: 0.25rem;
      padding: 0.3rem;
    }
    select:focus-visible,
    button:focus-visible {
      outline: 2px solid #2645ae;
      outline-offset: 2px;
    }
    .feedback {
      font-size: 0.875rem;
      margin-block-start: 0.25rem;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SiteLocalePicker {
  protected readonly locale = inject(InterfaceLocaleStore);
  protected readonly options = INTERFACE_LOCALE_CODE.map((code) => ({
    code,
    name: code === 'bg' ? 'Български' : 'English',
  }));

  protected async choose(control: HTMLSelectElement): Promise<void> {
    await this.locale.select(control.value);
    control.value = this.locale.locale();
  }
}
