import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('mobanDesktop', {
  isDesktop: true,
  platform: process.platform,
});
