import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { GmImportFileProjection } from '@shared/gm-import.js';
import { GmImportFields } from './gm-import-fields.js';

const picker: GmImportFileProjection = {
  importJournalRevision: 2,
  formId: 'CHR-043',
  importId: '60000000-0000-4000-8000-000000000001',
  campaignId: '60000000-0000-4000-8000-000000000002',
  contextId: '60000000-0000-4000-8000-000000000003',
  masterAuthorityRevision: 1,
  safeBoundary: true,
  stateRevision: 1,
  actorVisibilityRevision: 1,
  projectionRevision: 3,
  activeLocalOwnerIdOrNull: null,
  ownerContext: 'GM_IMPORT_CANDIDATE',
  originFormId: 'GM-002',
  returnFormId: 'GM-002',
  selectedCampaignCharacterIdOrNull: null,
  pickerProjectionRevision: 3,
  selectedFileOrNull: null,
  committedReceiptOrNull: null,
  reportOrNull: null,
};

describe('GM character file picker', () => {
  it('explains a refused upload when the host restores the original file picker', () => {
    const render = (fileRefused: boolean) =>
      renderToStaticMarkup(
        <GmImportFields
          projection={picker}
          uploadEnabled
          fileRefused={fileRefused}
          upload={vi.fn()}
          cancel={vi.fn()}
        />,
      );
    const message = 'Хост отклонил файл. Выберите файл персонажа ещё раз.';
    expect(render(true)).toContain('<p role="alert">' + message + '</p>');
    expect(render(false)).not.toContain(message);
  });

  it('only enables submission after a file is selected and returns on a native cancel', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const rootElement = document.createElement('div');
    const root = createRoot(rootElement);
    const cancel = vi.fn();
    const upload = vi.fn();
    try {
      act(() =>
        root.render(
          <GmImportFields projection={picker} uploadEnabled upload={upload} cancel={cancel} />,
        ),
      );
      const input = rootElement.querySelector('input');
      const submit = rootElement.querySelector('button');
      if (!input || !submit) throw Error('Missing file picker controls');
      expect(submit.disabled).toBe(true);
      expect(input.multiple).toBe(false);
      input.dispatchEvent(new Event('cancel'));
      expect(cancel).toHaveBeenCalledOnce();
      expect(upload).not.toHaveBeenCalled();
      Object.defineProperty(input, 'files', { value: [new File(['{}'], 'лист.json')] });
      act(() => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(submit.disabled).toBe(false);
      expect(rootElement.textContent).toContain('лист.json');
      expect(upload).not.toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('discards an in-flight read when the confirmed picker is replaced', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const abort = vi.spyOn(FileReader.prototype, 'abort');
    const upload = vi.fn();
    const container = document.createElement('div');
    const root = createRoot(container);
    const renderPicker = (revision: number) =>
      root.render(
        <GmImportFields
          key={revision}
          projection={{ ...picker, projectionRevision: revision }}
          uploadEnabled
          upload={upload}
          cancel={vi.fn()}
        />,
      );
    try {
      act(() => renderPicker(3));
      const input = container.querySelector('input');
      const button = container.querySelector('button');
      if (!input || !button) throw Error('Missing file picker controls');
      Object.defineProperty(input, 'files', { value: [new File(['{}'], 'первый.json')] });
      act(() => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      act(() => {
        button.click();
      });
      act(() => renderPicker(4));
      expect(abort).toHaveBeenCalledOnce();
      expect(upload).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain('первый.json');
      expect(container.querySelector('button')?.disabled).toBe(true);
    } finally {
      act(() => root.unmount());
      abort.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps character details absent when GM has names but no selected campaign character', () => {
    const html = renderToStaticMarkup(
      <GmImportFields
        uploadEnabled={false}
        upload={vi.fn()}
        cancel={vi.fn()}
        projection={{
          campaignId: picker.campaignId,
          contextId: picker.contextId,
          masterAuthorityRevision: 1,
          stateRevision: 1,
          actorVisibilityRevision: 1,
          projectionRevision: 2,
          safeBoundary: true,
          formId: 'GM-002',
          importJournalRevision: 1,
          campaignStatus: 'PAUSED',
          characterPanelVariant: 'EMPTY_NO_CHARACTER',
          selectedCampaignCharacterIdOrNull: null,
          selectedCharacterOrNull: null,
          characters: [
            { name: 'Ива', campaignCharacterId: '60000000-0000-4000-8000-000000000004' },
          ],
          pendingCandidates: [],
        }}
      />,
    );
    expect(html).toContain('Ива');
    expect(html).toContain('Персонаж не выбран');
    for (const field of [
      'Здоровье',
      'Органическая энергия',
      'Местоположение',
      'Ревизия маркера',
      'Место контроллера',
    ]) {
      expect(html).not.toContain(field);
    }
  });
});
