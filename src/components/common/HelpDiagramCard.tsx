/**
 * @file HelpDiagramCard.tsx
 * @author Turtle Village
 * @copyright Copyright (C) 2026 safubuki (Turtle Village)
 * @license GPL-3.0-or-later
 * @description ヘルプ内にSVGベクター図解を表示する共通カード。
 */

import React from 'react';
import { HELP_DIAGRAMS, type HelpDiagramId } from '../../constants/helpDiagrams';

interface HelpDiagramCardProps {
  diagramId: HelpDiagramId;
  className?: string;
}

const HelpDiagramCard: React.FC<HelpDiagramCardProps> = ({ diagramId, className = '' }) => {
  const diagram = HELP_DIAGRAMS[diagramId];

  return (
    <figure
      data-testid={`help-diagram-${diagramId}`}
      className={`my-1 overflow-hidden rounded-xl border border-gray-700/75 bg-slate-950/75 p-1.5 shadow-sm ${className}`.trim()}
    >
      <img
        src={diagram.src}
        alt={diagram.alt}
        loading="lazy"
        decoding="async"
        className="mx-auto block h-auto w-full max-w-[480px] rounded-lg select-none"
      />
      <figcaption className="sr-only">{diagram.caption}</figcaption>
    </figure>
  );
};

export default React.memo(HelpDiagramCard);
