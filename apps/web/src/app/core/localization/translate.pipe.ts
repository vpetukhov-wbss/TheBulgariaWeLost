import { Pipe, inject } from '@angular/core';
import { InterfaceLocaleStore } from './interface-locale.store';

@Pipe({ name: 't', pure: false })
export class TranslatePipe {
  private readonly locale = inject(InterfaceLocaleStore);

  transform(value: string | null | undefined, values?: readonly unknown[]): string {
    return this.locale.text(value, values);
  }
}
