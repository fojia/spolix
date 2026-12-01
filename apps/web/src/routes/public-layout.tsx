import type { ReactNode } from 'react';
import { Brand } from '@/components/brand.tsx';
import { LocaleSelect, ThemeSelect } from '@/components/preferences.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.tsx';

export function PublicLayout({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-svh flex-col">
      <div className="flex justify-end gap-2 p-4">
        <LocaleSelect className="w-auto" />
        <ThemeSelect className="w-auto" />
      </div>
      <div className="flex flex-1 flex-col items-center justify-start gap-6 px-4 pt-[10vh]">
        <Brand markClassName="size-8" className="text-lg" />
        <Card className="w-full max-w-sm">
          <CardHeader>
            <CardTitle>{title}</CardTitle>
            {description && <CardDescription>{description}</CardDescription>}
          </CardHeader>
          <CardContent>{children}</CardContent>
        </Card>
      </div>
    </div>
  );
}
