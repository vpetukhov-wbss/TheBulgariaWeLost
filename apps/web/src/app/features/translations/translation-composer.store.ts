import { DestroyRef, computed, inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import { firstValueFrom, forkJoin, type Observable } from 'rxjs';
import type { ContributorTranslationSource } from '../../api/generated/models/contributor-translation-source';
import type { StoryLocaleCode } from '../../api/generated/models/story-locale-code';
import type { TranslationContent } from '../../api/generated/models/translation-content';
import type { TranslationProposalDetail } from '../../api/generated/models/translation-proposal-detail';
import type { TranslationProposalSummary } from '../../api/generated/models/translation-proposal-summary';
import { TranslationsService } from '../../api/generated/services/translations.service';
import type { StrictHttpResponse } from '../../api/generated/strict-http-response';
import { actionError, problemCode } from '../../core/auth/auth-errors';

type TranslationDraft = {
  content: TranslationContent | null;
  sourceRevisionNumber: number;
  proposal: TranslationProposalDetail | null;
  etag: string | null;
  activity: 'loading' | 'saving' | null;
  dirty: boolean;
  conflict: boolean;
  error: string;
  notice: string;
};

type ComposerState = {
  source: ContributorTranslationSource | null;
  proposals: TranslationProposalSummary[];
  drafts: Partial<Record<StoryLocaleCode, TranslationDraft>>;
  selected: StoryLocaleCode | null;
  loading: boolean;
  loadError: string;
};

const initialState: ComposerState = {
  source: null,
  proposals: [],
  drafts: {},
  selected: null,
  loading: true,
  loadError: '',
};

function draftFromSource(source: ContributorTranslationSource): TranslationDraft {
  return {
    content: {
      title: '',
      blocks: source.content.blocks?.map(({ id, type }) => ({ id, type, text: '' })) ?? [],
    },
    sourceRevisionNumber: source.revisionNumber,
    proposal: null,
    etag: null,
    activity: null,
    dirty: false,
    conflict: false,
    error: '',
    notice: '',
  };
}

export const TranslationComposerStore = signalStore(
  withState(initialState),
  withComputed(({ selected, drafts }) => ({
    current: computed(() => {
      const code = selected();
      return code ? drafts()[code] : undefined;
    }),
  })),
  withMethods((store) => {
    const api = inject(TranslationsService);
    const destroyRef = inject(DestroyRef);
    let generation = 0;
    const run = <T>(request: Observable<T>) =>
      firstValueFrom(request.pipe(takeUntilDestroyed(destroyRef)));
    const currentGeneration = (value: number) => value === generation && !destroyRef.destroyed;

    function update(code: StoryLocaleCode, change: Partial<TranslationDraft>): void {
      const draft = store.drafts()[code];
      if (draft)
        patchState(store, ({ drafts }) => ({
          drafts: { ...drafts, [code]: { ...draft, ...change } },
        }));
    }

    function receipt(
      code: StoryLocaleCode,
      response: StrictHttpResponse<TranslationProposalDetail>,
    ): void {
      const proposal = response.body;
      update(code, {
        content: proposal.content,
        sourceRevisionNumber: proposal.sourceRevisionNumber,
        proposal,
        etag: response.headers.get('ETag'),
        dirty: false,
        conflict: false,
        error: '',
      });
      patchState(store, ({ proposals }) => ({
        proposals: [proposal, ...proposals.filter((item) => item.id !== proposal.id)],
      }));
    }

    async function select(code: StoryLocaleCode): Promise<void> {
      const source = store.source();
      if (!source) return;
      patchState(store, { selected: code });
      if (store.drafts()[code]) return;
      const proposal = store.proposals().find((item) => item.locale === code);
      const draft = draftFromSource(source);
      patchState(store, ({ drafts }) => ({
        drafts: {
          ...drafts,
          [code]: proposal ? { ...draft, content: null, activity: 'loading' } : draft,
        },
      }));
      if (!proposal) return;
      const request = generation;
      try {
        const response = await run(api.getMyTranslationProposal$Response({ id: proposal.id }));
        if (currentGeneration(request)) receipt(code, response);
      } catch (error: unknown) {
        if (currentGeneration(request))
          update(code, { error: actionError(error, 'Преводът не можа да се зареди.') });
      } finally {
        if (currentGeneration(request)) update(code, { activity: null });
      }
    }

    async function open(id: string): Promise<void> {
      const request = ++generation;
      patchState(store, initialState);
      try {
        const [source, proposals] = await run(
          forkJoin([
            api.getTranslationSource({ materialId: id }),
            api.listMyTranslationProposals({ materialId: id }),
          ]),
        );
        if (!currentGeneration(request)) return;
        patchState(store, { source, proposals: proposals.items, loading: false });
        if (proposals.items[0]) void select(proposals.items[0].locale);
      } catch (error: unknown) {
        if (!currentGeneration(request)) return;
        patchState(store, {
          loading: false,
          loadError: actionError(error, 'Материалът не е достъпен за превод.'),
        });
      }
    }

    async function reload(): Promise<void> {
      const code = store.selected();
      const source = store.source();
      if (!code || !source || store.current()?.activity) return;
      const request = generation;
      update(code, { activity: 'loading', error: '', notice: '' });
      try {
        const [original, proposals] = await run(
          forkJoin([
            api.getTranslationSource({ materialId: source.materialId }),
            api.listMyTranslationProposals({ materialId: source.materialId }),
          ]),
        );
        if (!currentGeneration(request)) return;
        const selected = store.selected();
        patchState(store, ({ drafts }) => ({
          source: original,
          proposals: proposals.items,
          drafts: { ...drafts, [code]: undefined },
        }));
        if (selected === code) await select(code);
      } catch (error: unknown) {
        if (currentGeneration(request))
          update(code, { error: actionError(error, 'Преводът не можа да се зареди.') });
      } finally {
        if (currentGeneration(request)) update(code, { activity: null });
      }
    }

    async function save(submit = false): Promise<void> {
      const code = store.selected();
      const draft = store.current();
      const source = store.source();
      if (
        !code ||
        !draft?.content ||
        !source ||
        draft.activity ||
        draft.conflict ||
        draft.proposal?.status === 'Submitted'
      )
        return;
      const content = { ...draft.content, title: draft.content.title.trim() };
      if (content.title.length < 3) {
        update(code, { error: 'Заглавието трябва да е поне 3 знака.' });
        return;
      }
      if (
        submit &&
        (content.blocks?.some((block) => !block.text.trim()) ||
          (!content.body?.trim() && !content.blocks?.length))
      ) {
        update(code, { error: 'Добави текст и попълни или премахни празните блокове.' });
        return;
      }
      const request = generation;
      update(code, { activity: 'saving', error: '', notice: '' });
      try {
        let proposal = draft.proposal;
        let etag = draft.etag;
        if (!proposal || draft.dirty || (submit && proposal.status !== 'Draft')) {
          const body = { content, sourceRevisionNumber: draft.sourceRevisionNumber };
          if (proposal && !etag) {
            update(code, {
              error: 'Липсва версия за безопасен запис. Зареди черновата отново.',
              conflict: true,
            });
            return;
          }
          const response = await run(
            proposal && etag
              ? api.saveTranslationDraft$Response({ id: proposal.id, 'If-Match': etag, body })
              : api.createTranslationProposal$Response({
                  materialId: source.materialId,
                  body: { ...body, locale: code },
                }),
          );
          if (!currentGeneration(request)) return;
          receipt(code, response);
          proposal = response.body;
          etag = response.headers.get('ETag');
        }
        if (submit) {
          if (!etag) {
            update(code, {
              error: 'Липсва версия за безопасен запис. Зареди черновата отново.',
              conflict: true,
            });
            return;
          }
          const response = await run(
            api.submitTranslationProposal$Response({ id: proposal.id, 'If-Match': etag }),
          );
          if (!currentGeneration(request)) return;
          receipt(code, response);
        }
        update(code, {
          notice: submit ? 'Преводът е изпратен за преглед.' : 'Черновата е запазена.',
        });
      } catch (error: unknown) {
        if (!currentGeneration(request)) return;
        const conflict =
          error instanceof HttpErrorResponse && (error.status === 412 || error.status === 409);
        update(code, {
          conflict,
          error: conflict
            ? 'Версията е променена. Незапазеният текст остава във формата.'
            : problemCode(error) === 'translation_text_required'
              ? 'Добави текст и попълни или премахни празните блокове.'
              : actionError(error, 'Преводът не можа да се запази.'),
        });
      } finally {
        if (currentGeneration(request)) update(code, { activity: null });
      }
    }

    return {
      open,
      select,
      reload,
      save,
      edit(fields: Partial<TranslationContent>): void {
        const code = store.selected();
        const draft = store.current();
        if (code && draft?.content && !draft.activity && draft.proposal?.status !== 'Submitted') {
          update(code, { content: { ...draft.content, ...fields }, dirty: true, notice: '' });
        }
      },
      useCurrentSource(): void {
        const code = store.selected();
        const source = store.source();
        if (code && source)
          update(code, { sourceRevisionNumber: source.revisionNumber, dirty: true, notice: '' });
      },
    };
  }),
);
