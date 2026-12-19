// RouteExplanationList.tsx - "Why Auto picked this" rows for the message metadata popover.
// Purely presentational: rows are computed by modelDisplay.buildRouteExplanationRows.

import '../styles/CostDetails.css';
import React from 'react';
import type { RouteExplanationRow } from '../modelDisplay';

interface RouteExplanationListProps {
  rows: RouteExplanationRow[];
  priceWarning?: string;
}

export const RouteExplanationList: React.FC<RouteExplanationListProps> = ({ rows, priceWarning }) => {
  if (rows.length === 0 && !priceWarning) return null;

  return (
    <div className='route-explanation' data-testid='route-explanation'>
      <div className='metadata-divider' />
      <strong className='route-heading'>Why this model?</strong>
      {rows.map((row) => (
        <div className={row.label === 'Why' ? 'metadata-item route-reason' : 'metadata-item'} key={row.label}>
          {row.label !== 'Why' && <span className='item-label'>{row.label}</span>}
          <span className='item-value'>{row.value}</span>
        </div>
      ))}
      {priceWarning && (
        <div className='route-price-warning' role='alert'>
          {priceWarning}
        </div>
      )}
    </div>
  );
};
