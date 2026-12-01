import type { LucideIcon } from 'lucide-react'
import { FlaskConical, UsersRound, HeartPulse, Lightbulb, Rabbit, Cpu } from 'lucide-react'
import { CATEGORIES } from '../types'

interface CategoryFilterProps {
  selected: string[]
  onChange: (categories: string[]) => void
}

// One icon per category, chosen for the subject rather than for a generic
// symbol: a community is people, health is a heartbeat, inspiration is a bulb,
// animals is an animal, tech is a chip.
const ICONS: Record<string, LucideIcon> = {
  science: FlaskConical,
  community: UsersRound,
  health: HeartPulse,
  inspiration: Lightbulb,
  animals: Rabbit,
  tech: Cpu,
}

export default function CategoryFilter({ selected, onChange }: CategoryFilterProps) {
  const toggle = (id: string) => {
    onChange(selected.includes(id) ? selected.filter(c => c !== id) : [...selected, id])
  }

  return (
    <div
      style={{
        display: 'flex',
        gap: 8,
        flexWrap: 'nowrap',
        overflowX: 'auto',
        paddingBottom: 4,
        scrollbarWidth: 'none',
        WebkitOverflowScrolling: 'touch',
      } as React.CSSProperties}
    >
      {/* "All" chip */}
      <button
        id="category-all"
        onClick={() => onChange([])}
        className={`chip${selected.length === 0 ? ' active' : ''}`}
        style={{ flexShrink: 0 }}
      >
        All
      </button>

      {CATEGORIES.map(cat => {
        const Icon = ICONS[cat.id]
        const isActive = selected.includes(cat.id)
        return (
          <button
            key={cat.id}
            id={`category-${cat.id}`}
            onClick={() => toggle(cat.id)}
            className={`chip${isActive ? ' active' : ''}`}
            aria-pressed={isActive}
            style={{ flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 7 }}
          >
            {Icon && (
              <span
                className="cat-icon-tile"
                style={{
                  background: isActive ? 'rgba(255,255,255,0.18)' : 'color-mix(in srgb, var(--brand-x) 16%, transparent)',
                  color: isActive ? '#fff' : 'var(--brand-x)',
                }}
              >
                <Icon size={13} strokeWidth={1.9} />
              </span>
            )}
            {cat.label}
          </button>
        )
      })}
    </div>
  )
}