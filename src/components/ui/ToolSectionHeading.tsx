'use client';

import { useContext } from 'react';
import { CollapsibleTitleContext } from '@/components/ui/CollapsibleSection';

/**
 * ToolSection's heading. Inside a CollapsibleSection with the same title the title is left out
 * (the collapsible's own title already shows it); the description stays.
 */
export function ToolSectionHeading({
  title,
  description,
  titleClassName,
}: {
  title: string;
  description?: string;
  titleClassName: string;
}) {
  const outerTitle = useContext(CollapsibleTitleContext);
  const showTitle = outerTitle !== title;
  if (!showTitle && !description) return null;
  return (
    <div className="ui-section-heading">
      {showTitle ? <h2 className={titleClassName}>{title}</h2> : null}
      {description ? <p className="type-caption">{description}</p> : null}
    </div>
  );
}
