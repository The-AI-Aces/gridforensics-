import React from 'react';
import type { LineageGraph as LineageGraphType } from '../types';

interface Props {
  graph: LineageGraphType;
  rootCauseService?: string;
  affectedDownstream?: string[];
  symptomService?: string;
}

const NODE_POSITIONS: Record<string, { x: number; y: number }> = {
  'substation-north-pmu': { x: 92, y: 72 },
  'smart-meter-mesh': { x: 92, y: 196 },
  'edge-gateway-gw04': { x: 280, y: 134 },
  'mqtt-telemetry-broker': { x: 468, y: 134 },
  'stream-normalizer': { x: 656, y: 134 },
  'timescale-grid-db': { x: 844, y: 134 },
  'load-forecast-ml': { x: 1030, y: 72 },
  'scada-dispatch-api': { x: 1030, y: 196 },
};

export const LineageGraph: React.FC<Props> = ({
  graph,
  rootCauseService,
  affectedDownstream = [],
  symptomService,
}) => {
  return (
    <div style={{ width: '100%', overflowX: 'auto' }}>
      <svg viewBox="0 0 1126 262" style={{ width: '100%', minWidth: 740, height: 242, display: 'block' }}>
        <defs>
          <marker id="arrow-ink" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" fill="#767d8c" />
          </marker>
          <marker id="arrow-vermilion" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" fill="#dc2626" />
          </marker>
        </defs>

        {graph.edges.map((edge) => {
          const from = NODE_POSITIONS[edge.from];
          const to = NODE_POSITIONS[edge.to];
          if (!from || !to) return null;
          const isHot =
            edge.from === rootCauseService ||
            (affectedDownstream.includes(edge.from) && affectedDownstream.includes(edge.to));
          return (
            <line
              key={`${edge.from}->${edge.to}`}
              x1={from.x + 74}
              y1={from.y}
              x2={to.x - 78}
              y2={to.y}
              stroke={isHot ? '#dc2626' : '#b8b09f'}
              strokeWidth={isHot ? 2.4 : 1.5}
              strokeDasharray={isHot ? '5 3' : undefined}
              markerEnd={isHot ? 'url(#arrow-vermilion)' : 'url(#arrow-ink)'}
            />
          );
        })}

        {graph.nodes.map((node) => {
          const pos = NODE_POSITIONS[node.id];
          if (!pos) return null;
          const isRoot = node.id === rootCauseService;
          const isDownstream = affectedDownstream.includes(node.id);
          const isSymptom = node.id === symptomService && !isRoot;

          let stroke = '#c2baa8';
          let fill = '#ffffff';
          let dotColor = '#047857';

          if (node.status === 'degraded') dotColor = '#b45309';
          if (node.status === 'failing') dotColor = '#dc2626';

          if (isRoot) {
            stroke = '#dc2626';
            fill = '#fef2f2';
          } else if (isDownstream || node.status === 'failing') {
            stroke = '#b45309';
            fill = '#fffbeb';
          }

          return (
            <g key={node.id} transform={`translate(${pos.x - 74}, ${pos.y - 27})`}>
              <rect
                width={148}
                height={54}
                rx={9}
                fill={fill}
                stroke={stroke}
                strokeWidth={isRoot ? 2.2 : 1.2}
              />
              <circle cx={14} cy={18} r={4.5} fill={dotColor} />
              <text x={24} y={21} fill="#111318" fontSize="11" fontWeight="700">
                {node.name}
              </text>
              <text x={12} y={39} fill={isRoot ? '#dc2626' : '#525866'} fontSize="10" fontWeight={isRoot ? '700' : '600'}>
                {isRoot ? 'ORIGIN FAULT' : isSymptom ? 'SYMPTOM' : node.kind.toUpperCase()}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};
