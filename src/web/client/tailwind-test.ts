import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';

Object.assign(window, { chortTailwindTest: { React, createRoot, flushSync } });
