import {
  closestCorners,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { cn } from '@/lib/utils.ts';

export type Containers = Record<string, string[]>;

export type MoveEvent = {
  id: string;
  from: string;
  to: string;
  prevId: string | null;
  nextId: string | null;
};

const ItemsContext = createContext<Containers>({});

function findContainer(items: Containers, id: string) {
  if (id in items) return id;
  return Object.keys(items).find((key) => items[key]!.includes(id));
}

/**
 * Multi-container sortable (list groups, board columns). Keeps an optimistic arrangement locally
 * until new `containers` arrive from the server.
 */
export function SortableBoard({
  containers,
  onMove,
  renderOverlay,
  disabled,
  children,
}: {
  containers: Containers;
  onMove: (event: MoveEvent) => void;
  renderOverlay: (id: string) => ReactNode;
  disabled?: boolean;
  children: ReactNode;
}) {
  const [state, setState] = useState({ source: containers, items: containers });
  const [active, setActive] = useState<{ id: string; from: string } | null>(null);
  if (state.source !== containers && !active) setState({ source: containers, items: containers });
  const items = state.items;
  const setItems = (update: (items: Containers) => Containers) =>
    setState((s) => ({ ...s, items: update(s.items) }));

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const onDragStart = ({ active }: DragStartEvent) => {
    const id = String(active.id);
    setActive({ id, from: findContainer(items, id)! });
  };

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    const id = String(active.id);
    const from = findContainer(items, id);
    const to = findContainer(items, String(over.id));
    if (!from || !to || from === to) return;
    setItems((current) => {
      const target = current[to]!;
      const overIndex = target.indexOf(String(over.id));
      const index = overIndex >= 0 ? overIndex : target.length;
      return {
        ...current,
        [from]: current[from]!.filter((i) => i !== id),
        [to]: [...target.slice(0, index), id, ...target.slice(index)],
      };
    });
  };

  const onDragEnd = ({ active: dragged, over }: DragEndEvent) => {
    const id = String(dragged.id);
    const origin = active?.from;
    setActive(null);
    if (!over || !origin) return setState({ source: containers, items: containers });
    const to = findContainer(items, id)!;
    let list = items[to]!;
    const overIndex = list.indexOf(String(over.id));
    const index = list.indexOf(id);
    if (overIndex >= 0 && overIndex !== index) list = arrayMove(list, index, overIndex);
    const position = list.indexOf(id);
    const unchanged = origin === to && containers[to]!.indexOf(id) === position;
    setItems((current) => ({ ...current, [to]: list }));
    if (unchanged) return;
    onMove({ id, from: origin, to, prevId: list[position - 1] ?? null, nextId: list[position + 1] ?? null });
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={disabled ? undefined : onDragStart}
      onDragOver={disabled ? undefined : onDragOver}
      onDragEnd={disabled ? undefined : onDragEnd}
      onDragCancel={() => {
        setActive(null);
        setState({ source: containers, items: containers });
      }}
    >
      <ItemsContext.Provider value={items}>{children}</ItemsContext.Provider>
      <DragOverlay>{active ? renderOverlay(active.id) : null}</DragOverlay>
    </DndContext>
  );
}

/** A drop container; `children` receives the current (optimistic) item ids. */
export function SortableContainer({
  id,
  direction = 'vertical',
  className,
  children,
}: {
  id: string;
  direction?: 'vertical' | 'horizontal';
  className?: string;
  children: (ids: string[]) => ReactNode;
}) {
  const items = useContext(ItemsContext)[id] ?? [];
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <SortableContext
      id={id}
      items={items}
      strategy={direction === 'vertical' ? verticalListSortingStrategy : horizontalListSortingStrategy}
    >
      <div ref={setNodeRef} className={cn(className, isOver && 'bg-accent/40')}>
        {children(items)}
      </div>
    </SortableContext>
  );
}

export function SortableItem({
  id,
  disabled,
  children,
}: {
  id: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled,
  });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(isDragging && 'opacity-40')}
      {...attributes}
      {...listeners}
    >
      {children}
    </div>
  );
}
