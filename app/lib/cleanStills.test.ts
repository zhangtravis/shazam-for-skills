import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('./upload',()=>({uploadFile:vi.fn()}));
import { uploadFile } from './upload';
import { uploadCleanStills } from './cleanStills';
const phases={contact:{stillPath:'file:///raw.jpg',landmarks:[]}};
beforeEach(()=>{vi.resetAllMocks();});
it('uploads the original unannotated file',async()=>{await uploadCleanStills(phases,{contact:'signed'});expect(uploadFile).toHaveBeenCalledWith('file:///raw.jpg','signed','image/jpeg');});
it('supports older APIs with a surfaced fallback',async()=>{const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});await uploadCleanStills(phases,undefined);expect(warn).toHaveBeenCalled();expect(uploadFile).not.toHaveBeenCalled();warn.mockRestore();});
it('retains errors for retry rather than treating gaps as success',async()=>{await expect(uploadCleanStills(phases,{})).rejects.toThrow('contact');vi.mocked(uploadFile).mockRejectedValue(new Error('upload failed'));await expect(uploadCleanStills(phases,{contact:'signed'})).rejects.toThrow('upload failed');});
