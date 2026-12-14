import { createContext, useContext } from 'react';
import { Modal as NativeModal, type ModalProps } from 'react-native';

export const LockedContext = createContext(false);

// Native dialogs live outside the page hierarchy. Keep their visibility state
// in the owning screen, but don't present them over the unlock prompt.
export function Modal({ visible = true, ...props }: ModalProps) {
  const locked = useContext(LockedContext);
  return <NativeModal {...props} visible={visible && !locked} />;
}
