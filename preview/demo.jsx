import React from 'react';
import { createRoot } from 'react-dom/client';
import '../src/styles/Theme.css';
import { InteractivePublicDemo } from '../src/components/InteractivePublicDemo';

createRoot(document.getElementById('demo')).render(<InteractivePublicDemo />);
