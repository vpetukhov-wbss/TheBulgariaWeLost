import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ArchiveSearchItem } from '../../api/generated/models/archive-search-item';
import type { FeaturedMaterial } from '../../api/generated/models/featured-material';
import { TranslatePipe } from '../../core/localization/translate.pipe';
import { ArchiveImagePreview } from './archive-image-preview';
import { openPreferredStoryLanguage } from '../translations/story-languages';

export const archiveMaterialTypes = {
  Story: 'История',
  Document: 'Документ',
  PhotoEssay: 'Фоторазказ',
  Episode: 'Епизод',
} as const;

type CardMaterial = FeaturedMaterial &
  Partial<Pick<ArchiveSearchItem, 'type' | 'summary' | 'language' | 'canonicalPath'>>;

@Component({
  selector: 'app-archive-result-card',
  imports: [NgTemplateOutlet, RouterLink, TranslatePipe, ArchiveImagePreview],
  templateUrl: './archive-result-card.html',
  styleUrl: './archive-result-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ArchiveResultCard {
  readonly material = input.required<CardMaterial>();
  readonly preferReadingLanguage = input(true);
  readonly headingLevel = input<2 | 3>(3);
  protected readonly types = archiveMaterialTypes;
  protected readonly preferredLanguage = openPreferredStoryLanguage;
}
