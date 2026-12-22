'use client';

import * as React from 'react';
import { ChevronsUpDown, FlaskConical, House, Plus } from 'lucide-react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from './ui/button';

export function ClusterSwitcher() {
  const clusterList = [
    {
      name: "Mau's Test Cluster",
      logo: FlaskConical,
    },
    {
      name: 'Home',
      logo: House,
    },
  ];

  const [activeTeam, setActiveTeam] = React.useState(clusterList[0]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button className="text-gray hover:bg-sidebar data-[state=open]:text-sidebar-accent-foreground h-8 max-w-[196px] min-w-0 shrink gap-1.5 rounded-full bg-gray-200/80 px-2.5 text-xs md:h-9 md:max-w-none md:shrink-0 md:gap-2 md:rounded-md md:bg-gray-200 md:px-4 md:text-sm">
          <div className="flex aspect-square size-5 shrink-0 items-center justify-center rounded-lg text-gray-500 md:size-8">
            <activeTeam.logo className="size-3.5 md:size-4" />
          </div>
          <div className="grid min-w-0 flex-1 text-left text-xs leading-tight md:text-sm">
            <span className="truncate font-medium">{activeTeam.name}</span>
          </div>
          <ChevronsUpDown className="ml-auto size-3.5 shrink-0 md:size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
        align="end"
        side={'bottom'}
        sideOffset={4}
      >
        <DropdownMenuLabel className="text-muted-foreground text-xs">
          Clusters
        </DropdownMenuLabel>
        {clusterList.map((team, index) => (
          <DropdownMenuItem
            key={team.name}
            onClick={() => setActiveTeam(team)}
            className="gap-2 p-2"
          >
            <div className="flex size-6 items-center justify-center rounded-md border">
              <team.logo className="size-3.5 shrink-0" />
            </div>
            {team.name}
            <DropdownMenuShortcut>⌘{index + 1}</DropdownMenuShortcut>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem className="gap-2 p-2">
          <div className="flex size-6 items-center justify-center rounded-md border bg-transparent">
            <Plus className="size-4" />
          </div>
          <div className="text-muted-foreground font-medium">Add cluster</div>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
