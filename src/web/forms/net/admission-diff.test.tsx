import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  admissionFullCopyDiffValue,
  importedFullCopyDiffValue,
} from '@shared/campaign-admission-proposal.js';
import { admissionMechanicalChanges } from '@shared/campaign-admission-sheet.js';
import source from '../../../../tests/fixtures/campaign-lobby-owner.json';
import { AdmissionDiff } from './admission-fields.js';

const publication = source.admissionSource;
const original = admissionFullCopyDiffValue(publication.fullCampaignCopyDiffs[0]);

// Vary the captured proposal to exercise the presentation of host-provided values.
// The first two bolt stacks have identical names and quality but distinct review IDs.
function changedProposal() {
  const { beforeSheet, afterSheet } = original;
  const second = afterSheet.skills.entries[1]!;
  const retained = { ...second, bonus: second.bonus - 1, slotCost: second.slotCost - 1 };
  const entries = [...afterSheet.inventoryReview.entries];
  entries.splice(2, 1);
  entries[2] = { ...entries[2]!, quantity: entries[2]!.quantity - 1 };
  const hp = afterSheet.runtime.maxHp - 1;
  const changed = {
    ...afterSheet,
    inventoryReview: { ...afterSheet.inventoryReview, entries },
    skills: {
      ...afterSheet.skills,
      entries: [retained],
      usedSlots: retained.slotCost,
      remainingSlots: afterSheet.skills.maxSlots - retained.slotCost,
    },
    runtime: { ...afterSheet.runtime, currentHp: hp, maxHp: hp },
  };
  return admissionFullCopyDiffValue({
    ...original,
    afterSheet: changed,
    changes: admissionMechanicalChanges(beforeSheet, changed),
  });
}

describe('NET-027 public changes', () => {
  it.each(['DEVICE_REQUEST', 'MASTER_IMPORT'])(
    'pairs the surviving skill and stack after earlier entries are removed for %s',
    (origin) => {
      const proposal = changedProposal();
      const diff =
        origin === 'DEVICE_REQUEST'
          ? proposal
          : importedFullCopyDiffValue({ ...proposal, reviewCopyIdOrNull: null });
      const root = document.createElement('div');
      root.innerHTML = renderToStaticMarkup(
        <AdmissionDiff diff={diff} items={publication.itemLabels} groups={[]} />,
      );
      const table = root.querySelector('table[aria-label="Что изменилось"]')!;
      const cells = (label: string) => {
        const rows = [...table.querySelectorAll('tbody tr')].filter(
          (row) => row.querySelector('th[scope="row"]')?.textContent === label,
        );
        expect(rows, label).toHaveLength(1);
        return [...rows[0]!.querySelectorAll('td')].map((cell) => cell.textContent);
      };
      expect(cells('Навык · Рукопашный бой · Удалено')[0]).toBe('Бонус +5, слотов 5');
      expect(cells('Навык · Борьба')).toEqual(['Бонус +5, слотов 5', 'Бонус +4, слотов 4']);
      expect(cells('Предмет · Арбалетный болт · Удалено')[0]).toContain('× 20');
      expect(cells('Предмет · Арбалетный болт')).toEqual([
        expect.stringContaining('× 3'),
        expect.stringContaining('× 2'),
      ]);
      expect(table.textContent).not.toContain('Любой заявленный стартовый предмет');
      // The weapon acquired a decision receipt but its public profile did not change.
      expect(table.textContent).not.toContain('Лёгкий арбалет');
      const sheets = root.querySelectorAll('section[aria-label="Полный лист персонажа"]');
      expect(sheets).toHaveLength(2);
      for (const sheet of sheets) expect(sheet.textContent).toContain('Лёгкий арбалет');
      expect(cells('Текущие ОЗ')).toEqual(['100', '99']);
      expect(cells('Максимум ОЗ')).toEqual(['100', '99']);
      for (const id of [
        proposal.sourceUuid,
        proposal.sourceSnapshotChecksum,
        proposal.reviewCopyIdOrNull,
        proposal.campaignCharacterIdOrNull,
        ...diff.beforeSheet.skills.entries.map((s) => s.skillKey),
        ...[diff.beforeSheet, diff.afterSheet].flatMap((sheet) =>
          sheet.inventoryReview.entries.flatMap((item) => [
            item.reviewItemId,
            item.sourceEntryIdOrNull,
            item.weaponDecisionReceiptIdOrNull,
            item.item.kind === 'CATALOG' ? item.item.itemTypeId : null,
          ]),
        ),
      ])
        if (id !== null) expect(root.innerHTML).not.toContain(id);
    },
  );
  it('distinguishes an override that retains the original weapon values', () => {
    const sheet = original.afterSheet;
    const entries = sheet.inventoryReview.entries.map((entry) =>
      entry.weaponProfileOrNull === null
        ? entry
        : {
            ...entry,
            weaponProfileOrNull: {
              ...entry.weaponProfileOrNull,
              statSource: 'MASTER_OVERRIDE' as const,
            },
          },
    );
    const afterSheet = { ...sheet, inventoryReview: { ...sheet.inventoryReview, entries } };
    const diff = admissionFullCopyDiffValue({
      ...original,
      afterSheet,
      changes: admissionMechanicalChanges(original.beforeSheet, afterSheet),
    });
    const root = document.createElement('div');
    root.innerHTML = renderToStaticMarkup(
      <AdmissionDiff diff={diff} items={publication.itemLabels} groups={[]} />,
    );
    const change = [...root.querySelectorAll('table[aria-label="Что изменилось"] tbody tr')].find(
      (row) => row.querySelector('th')?.textContent === 'Предмет · Лёгкий арбалет',
    );
    const cells = change!.querySelectorAll('td');
    expect(cells[0]!.textContent).toContain('Проверенная формула игрока');
    expect(cells[1]!.textContent).toContain('Решение мастера');
  });
  it('uses the registry label for the permanent Trogr grant on both sheets', () => {
    const withGrant = (sheet: typeof original.beforeSheet) => ({
      ...sheet,
      permanentGrants: [{ kind: 'TROGR_GROSS', bonusBefore: 0, bonusAfter: 3 }] as const,
      skills: {
        ...sheet.skills,
        entries: [
          ...sheet.skills.entries,
          {
            skillKey: 'GROSS',
            label: 'Владение грубым оружием',
            source: 'SYMBIONT_PERMANENT',
            bonus: 3,
            slotCost: 0,
          } as const,
        ],
      },
    });
    const beforeSheet = withGrant(original.beforeSheet);
    const afterSheet = withGrant(original.afterSheet);
    const diff = admissionFullCopyDiffValue({
      ...original,
      beforeSheet,
      afterSheet,
      changes: admissionMechanicalChanges(beforeSheet, afterSheet),
    });
    const html = renderToStaticMarkup(
      <AdmissionDiff diff={diff} items={publication.itemLabels} groups={[]} />,
    );
    expect(html.match(/Владение грубым оружием · 0 → 3/gu)).toHaveLength(2);
  });
  it('rejects a stale change list before showing either sheet', () => {
    const changed = { ...changedProposal(), changes: original.changes };
    expect(() =>
      renderToStaticMarkup(
        <AdmissionDiff diff={changed} items={publication.itemLabels} groups={[]} />,
      ),
    ).toThrow();
  });
});
