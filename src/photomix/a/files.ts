import { addPhotos } from './ops';

/** Open the system's photo picker (the camera is offered there on phones). */
export function pickPhotos(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = true;
  input.className = 'pma-file';
  input.onchange = () => {
    const files = [...(input.files ?? [])];
    input.remove();
    void addPhotos(files);
  };
  // some browsers only open pickers for inputs that are in the page
  document.body.appendChild(input);
  input.click();
}
