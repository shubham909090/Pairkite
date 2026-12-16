// Preload for the command review window only: three calls, nothing else.
import { contextBridge, ipcRenderer } from 'electron';

export interface CommandPromptApi {
  load(): Promise<{ id: string; helperName: string; command: string }>;
  decide(id: string, run: boolean): Promise<void>;
  endSession(id: string): Promise<void>;
}

const api: CommandPromptApi = {
  load: () => ipcRenderer.invoke('command:load'),
  decide: (id, run) => ipcRenderer.invoke('command:decide', String(id), run === true),
  endSession: (id) => ipcRenderer.invoke('command:endSession', String(id)),
};

contextBridge.exposeInMainWorld('commandPrompt', api);
