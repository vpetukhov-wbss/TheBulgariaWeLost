import { Pipe, computed, inject } from '@angular/core';
import { InterfaceLocaleStore } from './interface-locale.store';

const dateFormats = {
  date: { dateStyle: 'medium' },
  timestamp: { dateStyle: 'medium', timeStyle: 'short' },
  seconds: { dateStyle: 'medium', timeStyle: 'medium' },
  utcDate: { dateStyle: 'medium', timeZone: 'UTC' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

@Pipe({ name: 'siteDate', pure: false })
export class SiteDatePipe {
  private readonly locale = inject(InterfaceLocaleStore);
  private readonly format = computed(() => {
    const locale = this.locale.locale();
    return {
      date: new Intl.DateTimeFormat(locale, dateFormats.date),
      timestamp: new Intl.DateTimeFormat(locale, dateFormats.timestamp),
      seconds: new Intl.DateTimeFormat(locale, dateFormats.seconds),
      utcDate: new Intl.DateTimeFormat(locale, dateFormats.utcDate),
    };
  });

  transform(
    value: string | number | Date | null | undefined,
    style: keyof typeof dateFormats,
  ): string | null {
    if (value == null) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : this.format()[style].format(date);
  }
}

@Pipe({ name: 'siteNumber', pure: false })
export class SiteNumberPipe {
  private readonly locale = inject(InterfaceLocaleStore);
  private readonly format = computed(() => new Intl.NumberFormat(this.locale.locale()));

  transform(value: number | null | undefined): string | null {
    return value == null ? null : this.format().format(value);
  }
}
