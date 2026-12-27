import React from 'react';
import { createRoot } from 'react-dom/client';
import '../src/styles/Theme.css';
import '../src/styles/mobile.css';
import { useViewportHeight } from '../src/hooks/useViewportHeight';
import DemoWorkspace from '../src/components/DemoWorkspace';

function Preview() {
  useViewportHeight();
  return <DemoWorkspace site="https://prismatix-app.vercel.app" mark="/assets/mark.svg" />;
}

createRoot(document.getElementById('demo')).render(<Preview />);
