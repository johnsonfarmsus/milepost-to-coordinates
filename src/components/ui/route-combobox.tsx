'use client';

import * as React from 'react';
import { Command } from 'cmdk';
import { Check, ChevronsUpDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export type RouteOption = {
  id: string;
  routeNumber: string;
  routeType: string;
};

type Props = {
  options: RouteOption[];
  value: string | null;
  onChange: (id: string | null) => void;
  placeholder?: string;
  disabled?: boolean;
};

const TYPE_LABEL: Record<string, string> = {
  INTERSTATE: 'Interstate',
  US_HIGHWAY: 'US Highway',
  STATE_ROUTE: 'State Route',
};

export function RouteCombobox({
  options,
  value,
  onChange,
  placeholder = 'Select route…',
  disabled,
}: Props) {
  const [open, setOpen] = React.useState(false);
  const selected = options.find((o) => o.id === value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className="w-full justify-between font-normal"
        >
          {selected ? selected.routeNumber : <span className="text-muted-foreground">{placeholder}</span>}
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="p-0 w-[var(--radix-popover-trigger-width)]" align="start">
        <Command
          className="rounded-md"
          filter={(value, search) => {
            // value is the option.id; we want to filter by routeNumber.
            const opt = options.find((o) => o.id === value);
            if (!opt) return 0;
            return opt.routeNumber.toLowerCase().includes(search.toLowerCase()) ? 1 : 0;
          }}
        >
          <Command.Input
            placeholder="Type to filter…"
            className="flex h-10 w-full rounded-md border-b bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground"
          />
          <Command.List className="max-h-72 overflow-y-auto p-1">
            <Command.Empty className="px-3 py-2 text-sm text-muted-foreground">
              No routes found.
            </Command.Empty>
            {options.map((opt) => (
              <Command.Item
                key={opt.id}
                value={opt.id}
                onSelect={(v) => {
                  onChange(v === value ? null : v);
                  setOpen(false);
                }}
                className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-sm text-sm cursor-pointer data-[selected=true]:bg-accent"
              >
                <span className="font-medium">{opt.routeNumber}</span>
                <span className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">{TYPE_LABEL[opt.routeType] || opt.routeType}</span>
                  <Check className={cn('h-4 w-4', value === opt.id ? 'opacity-100' : 'opacity-0')} />
                </span>
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
