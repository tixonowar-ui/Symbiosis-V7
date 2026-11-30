import type { ReactElement, ReactNode } from 'react';

import type { ActionKey } from '@generated/types/atlas.js';

import { availableFormActions } from '../forms/index.js';
import type { ImplementedFormAction, ImplementedFormId } from '../forms/index.js';
import { getAtlasFormModel } from './atlas-data.js';
import type { AtlasFormModel } from './atlas-data.js';

export interface AtlasActionSelection {
  readonly actionKey: ActionKey;
  readonly formId: ImplementedFormId;
  readonly label: string;
}

export interface AtlasFormProps {
  readonly availableActionKeys: readonly ActionKey[];
  readonly actionLabel?: (action: ImplementedFormAction) => string;
  readonly formId: string;
  readonly onAction: (selection: AtlasActionSelection) => void;
  readonly projectionContent?: ReactNode;
  readonly playerContentOnly?: boolean;
}

interface AtlasFormContentProps {
  readonly availableActionKeys: AtlasFormProps['availableActionKeys'];
  readonly actionLabel?: AtlasFormProps['actionLabel'];
  readonly model: AtlasFormModel;
  readonly onAction: AtlasFormProps['onAction'];
  readonly projectionContent?: ReactNode;
  readonly playerContentOnly?: boolean;
}

function StringList({ values, attribute }: { values: readonly string[]; attribute: string }) {
  return (
    <ul>
      {values.map((value) => (
        <li key={value} data-atlas-value={attribute}>
          {value}
        </li>
      ))}
    </ul>
  );
}

function Action({
  action,
  formId,
  onAction,
}: {
  readonly action: ImplementedFormAction;
  readonly formId: ImplementedFormId;
  readonly onAction: AtlasFormProps['onAction'];
}): ReactElement {
  return (
    <li>
      <button
        type="button"
        data-atlas-action={action.label}
        data-atlas-action-key={action.actionKey}
        onClick={() => {
          onAction({ actionKey: action.actionKey, formId, label: action.label });
        }}
      >
        {action.label}
      </button>
    </li>
  );
}

function Actions({
  availableActionKeys,
  actionLabel,
  model,
  onAction,
}: AtlasFormContentProps): ReactElement {
  const actions = availableFormActions(model.id, availableActionKeys);
  if (actions.length === 0)
    return <p data-atlas-actions="available-empty">Хост не назначил доступных действий.</p>;

  return (
    <ul data-atlas-actions="available">
      {actions.map((action) => (
        <Action
          key={action.actionKey}
          action={actionLabel ? { ...action, label: actionLabel(action) } : action}
          formId={model.id}
          onAction={onAction}
        />
      ))}
    </ul>
  );
}

function AtlasFormContent({
  availableActionKeys,
  actionLabel,
  model,
  onAction,
  projectionContent,
  playerContentOnly = false,
}: AtlasFormContentProps): ReactElement {
  if (playerContentOnly)
    return (
      <>
        <header>
          <h1 id={`${model.id}-title`}>{model.title}</h1>
        </header>
        {projectionContent}
        <section aria-labelledby={`${model.id}-actions`}>
          <h2 id={`${model.id}-actions`}>Доступные действия</h2>
          <Actions
            availableActionKeys={availableActionKeys}
            actionLabel={actionLabel}
            model={model}
            onAction={onAction}
          />
        </section>
      </>
    );
  return (
    <>
      <header>
        <p>{model.id}</p>
        <h1 id={`${model.id}-title`}>{model.title}</h1>
      </header>

      <section aria-labelledby={`${model.id}-metadata`}>
        <h2 id={`${model.id}-metadata`}>Метаданные атласа</h2>
        <dl data-atlas-metadata>
          <dt>Type</dt>
          <dd>{model.type}</dd>
          <dt>Route</dt>
          <dd>{model.route}</dd>
          <dt>Domain</dt>
          <dd>{model.domain}</dd>
        </dl>
        <h3>Roles</h3>
        <StringList values={model.roles} attribute="role" />
        <h3>Contexts</h3>
        <StringList values={model.contexts} attribute="context" />
      </section>

      <section aria-labelledby={`${model.id}-states`}>
        <h2 id={`${model.id}-states`}>Состояния</h2>
        <ul>
          {model.states.map((state) => (
            <li key={state.name} data-atlas-state={state.name}>
              <strong>{state.name}</strong>: {state.description}
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby={`${model.id}-fields`}>
        <h2 id={`${model.id}-fields`}>Required fields</h2>
        <StringList values={model.requiredFields} attribute="required-field" />
      </section>

      <section aria-labelledby={`${model.id}-qa`}>
        <h2 id={`${model.id}-qa`}>QA scenarios</h2>
        <StringList values={model.qaScenarioIds} attribute="qa-scenario" />
      </section>

      <section aria-labelledby={`${model.id}-slots`}>
        <h2 id={`${model.id}-slots`}>Объявленные слоты</h2>
        <StringList values={model.slots} attribute="declared-slot" />
      </section>

      {projectionContent}

      <section aria-labelledby={`${model.id}-actions`}>
        <h2 id={`${model.id}-actions`}>Доступные действия</h2>
        <Actions
          availableActionKeys={availableActionKeys}
          actionLabel={actionLabel}
          model={model}
          onAction={onAction}
        />
      </section>
    </>
  );
}

export function AtlasForm({
  availableActionKeys,
  actionLabel,
  formId,
  onAction,
  projectionContent,
  playerContentOnly = false,
}: AtlasFormProps): ReactElement {
  const model = getAtlasFormModel(formId);
  const content = (
    <AtlasFormContent
      availableActionKeys={availableActionKeys}
      actionLabel={actionLabel}
      model={model}
      onAction={onAction}
      projectionContent={projectionContent}
      playerContentOnly={playerContentOnly}
    />
  );

  if (model.type === 'component') {
    return (
      <section
        aria-labelledby={`${model.id}-title`}
        data-atlas-form-id={model.id}
        data-atlas-form-type={model.type}
      >
        {content}
      </section>
    );
  }

  if (model.type === 'screen') {
    return (
      <main data-atlas-form-id={model.id} data-atlas-form-type={model.type}>
        {content}
      </main>
    );
  }

  return (
    <dialog
      open
      aria-labelledby={`${model.id}-title`}
      data-atlas-form-id={model.id}
      data-atlas-form-type={model.type}
    >
      {content}
    </dialog>
  );
}
