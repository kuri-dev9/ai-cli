import { cn } from '@/shared/utils';

type AgentCategoryTabsSectionProps<T extends string> = {
  tabs: { id: T; label: string }[];
  selected: T;
  onSelect: (id: T) => void;
};

/** Rendered by AgentsSettingsTab to switch between the selected agent's categories, for a provider and for local models alike. */
export default function AgentCategoryTabsSection<T extends string>({
  tabs,
  selected,
  onSelect,
}: AgentCategoryTabsSectionProps<T>) {
  return (
    <div className="flex-shrink-0 border-b border-border">
      <div role="tablist" className="flex overflow-x-auto px-2 md:px-4">
        {tabs.map(({ id, label }) => (
          <button
            key={id}
            role="tab"
            aria-selected={selected === id}
            onClick={() => onSelect(id)}
            className={cn(
              'whitespace-nowrap border-b-2 px-4 py-3 text-sm font-medium touch-manipulation transition-colors duration-150',
              selected === id
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
