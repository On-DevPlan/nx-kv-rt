// 两列看板（待办 / 已完成）：@dnd-kit 拖拽流转。
// 拖到「已完成」= 标记完成；拖回「待办」= 退回。落点由父组件执行并负责失败回滚。
import { useState } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import type { RtEntry } from '../shared/types.js';
import EntryCard from './EntryCard.js';

type ColumnId = 'open' | 'done';

function DraggableCard({
  entry,
  children,
}: {
  entry: RtEntry;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: `entry-${entry.id}-${entry.status}` });
  return (
    <div
      ref={setNodeRef}
      className={`rt-drag${isDragging ? ' is-dragging' : ''}`}
      style={
        transform
          ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
          : undefined
      }
      {...listeners}
      {...attributes}
    >
      {children}
    </div>
  );
}

function Column({
  id,
  title,
  count,
  children,
  empty,
  onCreate,
}: {
  id: ColumnId;
  title: string;
  count: number;
  children: React.ReactNode;
  empty: string;
  onCreate?: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <section className={`rt-col${isOver ? ' is-over' : ''}`} ref={setNodeRef}>
      <div className="rt-col-head">
        <span className={`rt-col-dot rt-col-dot-${id}`} />
        <span className="rt-col-title">{title}</span>
        <span className="rt-col-count">{count}</span>
      </div>
      <div className="rt-col-body">
        {count === 0 ? (
          <button
            type="button"
            className="rt-col-empty"
            onClick={onCreate}
            disabled={!onCreate}
            title={onCreate ? '新建一条任务' : undefined}
          >
            {empty}
          </button>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

export default function Board({
  entries,
  rtBase,
  importing,
  onPreview,
  onEdit,
  onDelete,
  onImport,
  onReopen,
  onMove,
  onCreate,
  canClaim,
}: {
  entries: RtEntry[];
  rtBase: string;
  importing: number;
  onPreview: (images: Array<{ src: string; alt: string }>, index: number) => void;
  onEdit: (entry: RtEntry) => void;
  onDelete: (entry: RtEntry) => void;
  onImport: (entry: RtEntry) => void;
  onReopen: (entry: RtEntry) => void;
  onMove: (entry: RtEntry, to: ColumnId) => void;
  onCreate: () => void;
  canClaim: boolean;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const [activeId, setActiveId] = useState<string | null>(null);
  // 新的在前：待办按编号倒序，已完成按完成时间倒序（无时间时按编号）。
  const open = entries.filter((e) => e.status === 'open').sort((a, b) => b.id - a.id);
  const done = entries
    .filter((e) => e.status === 'done')
    .sort((a, b) => (b.doneAt || '').localeCompare(a.doneAt || '') || b.id - a.id);
  const active = activeId ? entries.find((e) => `entry-${e.id}-${e.status}` === activeId) : undefined;

  function handleStart(e: DragStartEvent) {
    setActiveId(String(e.active.id));
  }
  function handleEnd(e: DragEndEvent) {
    setActiveId(null);
    const over = e.over?.id;
    if (over !== 'open' && over !== 'done') return;
    const entry = entries.find((x) => `entry-${x.id}-${x.status}` === String(e.active.id));
    if (!entry || entry.status === over) return;
    onMove(entry, over);
  }

  const renderCard = (entry: RtEntry) => (
    <DraggableCard key={`${entry.id}-${entry.status}`} entry={entry}>
      <EntryCard
        entry={entry}
        rtBase={rtBase}
        importing={importing === entry.id}
        onPreview={onPreview}
        onEdit={() => onEdit(entry)}
        onDelete={() => onDelete(entry)}
        onImport={() => onImport(entry)}
        onReopen={() => onReopen(entry)}
        canClaim={canClaim}
      />
    </DraggableCard>
  );

  return (
    <DndContext sensors={sensors} onDragStart={handleStart} onDragEnd={handleEnd} onDragCancel={() => setActiveId(null)}>
      <div className="rt-board">
        <Column id="open" title="待办" count={open.length} empty="＋ 拖到这里是待办，点这里也能新建" onCreate={onCreate}>
          {open.map(renderCard)}
        </Column>
        <Column id="done" title="已完成" count={done.length} empty="完成后会出现在这里（也可直接拖过来）">
          {done.map(renderCard)}
        </Column>
      </div>
      <DragOverlay dropAnimation={null}>
        {active ? (
          <div className="rt-drag-overlay">
            <EntryCard
              entry={active}
              rtBase={rtBase}
              importing={false}
              onPreview={() => undefined}
              onEdit={() => undefined}
              onDelete={() => undefined}
              onImport={() => undefined}
              onReopen={() => undefined}
              canClaim={false}
            />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
