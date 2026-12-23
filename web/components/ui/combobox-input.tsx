"use client";

import { useState } from "react";
import { defaultFilter } from "cmdk";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

type Props = {
  value: string;
  onChange: (value: string) => void;
  options: string[];
  placeholder?: string;
  // What is shown for a value; the value itself is what gets saved.
  getLabel?: (value: string) => string;
};

export function ComboboxInput({ value, onChange, options, placeholder, getLabel = (v) => v }: Props) {
  const [open, setOpen] = useState(false);
  const [inputValue, setInputValue] = useState("");

  // A typed name of a listed option is that option, not a new value.
  const entered = inputValue.trim();
  const typed = entered.toLowerCase();
  const listed = options.some((o) => o.toLowerCase() === typed || getLabel(o).toLowerCase() === typed);
  const allOptions = entered && !listed
    ? [...options, entered]
    : options;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          className="w-full justify-between font-normal"
        >
          {value ? getLabel(value) : placeholder || "Izaberi..."}
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-full p-0">
        <Command filter={(value, search, keywords) => defaultFilter(value, search.trim(), keywords)}>
          <CommandInput
            placeholder="Izaberi ili unesi novi..."
            className="placeholder:text-[var(--wb-muted)]"
            value={inputValue}
            onValueChange={setInputValue}
          />
          <CommandList>
            <CommandEmpty>
              <button
                className="w-full px-4 py-2 text-left text-sm hover:bg-muted"
                onClick={() => {
                  onChange(entered);
                  setOpen(false);
                  setInputValue("");
                }}
              >
                Dodaj &quot;{entered}&quot;
              </button>
            </CommandEmpty>
            <CommandGroup>
              {allOptions.map((opt) => (
                <CommandItem
                  key={opt}
                  value={opt}
                  keywords={[getLabel(opt)]}
                  onSelect={() => {
                    onChange(opt);
                    setOpen(false);
                    setInputValue("");
                  }}
                >
                  <Check
                    className={`mr-2 h-4 w-4 ${value === opt ? "opacity-100" : "opacity-0"}`}
                  />
                  {getLabel(opt)}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}