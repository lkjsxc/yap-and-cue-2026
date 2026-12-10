"""CPU-only Qwen3 non-thinking LoRA SFT and DPO with assistant-only loss.

The serving prefix is the Qwen3 chat template with enable_thinking=False.
Reference scores are frozen at the initial adapter (or the unmodified base for direct DPO) before preference updates.
Reused from the Qwen evaluation of 2026-12-10.
"""
import argparse
import itertools
import json
import math
from pathlib import Path
import random

from peft import LoraConfig, PeftModel, get_peft_model
import torch
from torch.nn import functional as F
from transformers import AutoModelForCausalLM, AutoTokenizer

def encode(tokenizer, messages, answer):
    prefix = tokenizer.apply_chat_template(
        messages, tokenize=True, add_generation_prompt=True,
        enable_thinking=False, return_dict=True,
    )['input_ids']
    rendered = tokenizer.decode(prefix, skip_special_tokens=False)
    if not rendered.endswith('<think>\n\n</think>\n\n'):
        raise ValueError('Non-thinking template did not insert the expected empty reasoning block')
    if not answer or '<think>' in answer or '</think>' in answer:
        raise ValueError('Expected visible answer text only')
    target = tokenizer(answer, add_special_tokens=False)['input_ids'] + [tokenizer.eos_token_id]
    return prefix + target, len(prefix)

def response_logps(model, batch, pad_id):
    width = max(len(ids) for ids, _ in batch)
    first_prediction = min(start for _, start in batch) - 1
    input_ids = torch.tensor([ids + [pad_id] * (width - len(ids)) for ids, _ in batch])
    mask = torch.arange(width)[None, :] < torch.tensor([len(ids) for ids, _ in batch])[:, None]
    labels = input_ids[:, first_prediction + 1:].clone()
    supervised = mask & (torch.arange(width)[None, :] >= torch.tensor([start for _, start in batch])[:, None])
    labels.masked_fill_(~supervised[:, first_prediction + 1:], -100)
    logits = model(input_ids=input_ids, attention_mask=mask.long(), logits_to_keep=width - first_prediction).logits
    loss = F.cross_entropy(logits[:, :-1].float().transpose(1, 2), labels, reduction='none')
    return -loss.sum(1), (labels != -100).sum(1)

def chunks(indices, size):
    for offset in range(0, len(indices), size):
        yield indices[offset:offset + size]

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage', choices=['sft', 'preference'])
    parser.add_argument('data', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--base', type=Path, required=True)
    parser.add_argument('--adapter', type=Path)
    parser.add_argument('--threads', type=int, default=8)
    parser.add_argument('--rank', type=int, default=16)
    parser.add_argument('--alpha', type=int)
    parser.add_argument('--epochs', type=int, default=2)
    parser.add_argument('--lr', type=float)
    parser.add_argument('--beta', type=float, default=.10)
    parser.add_argument('--chosen-weight', type=float, default=.60)
    parser.add_argument('--microbatch', type=int, default=2)
    parser.add_argument('--batch', type=int, default=8)
    parser.add_argument('--max-steps', type=int)
    # Length penalty: compare per-token log ratios, so a longer chosen answer earns no extra margin,
    # and optionally subtract alpha * (chosen tokens - rejected tokens) from the margin (R-DPO).
    parser.add_argument('--length-norm', action='store_true')
    parser.add_argument('--length-alpha', type=float, default=0.0)
    args = parser.parse_args()
    if args.rank < 1 or (args.alpha is not None and args.alpha < 1):
        parser.error('rank and alpha must be positive')
    if args.batch < args.microbatch or args.batch % args.microbatch:
        parser.error('batch must be divisible by microbatch')
    torch.set_num_threads(args.threads)
    torch.set_num_interop_threads(1)
    torch.manual_seed(281604)
    rng = random.Random(281604)
    tokenizer = AutoTokenizer.from_pretrained(args.base, local_files_only=True)
    base = AutoModelForCausalLM.from_pretrained(args.base, dtype=torch.bfloat16, local_files_only=True).cpu()
    base.config.use_cache = False
    if args.adapter:
        model = PeftModel.from_pretrained(base, args.adapter, is_trainable=True)
    else:
        model = get_peft_model(base, LoraConfig(r=args.rank, lora_alpha=args.alpha if args.alpha is not None else 2 * args.rank, lora_dropout=.05,
            target_modules='all-linear', task_type='CAUSAL_LM'))
    model.print_trainable_parameters()
    data = [json.loads(line) for line in args.data.read_text().splitlines()]
    pref = args.stage == 'preference'
    if pref:
        examples = [tuple(encode(tokenizer, row['messages'], row[k]) for k in ('chosen', 'rejected')) for row in data]
    else:
        examples = [(encode(tokenizer, row['messages'][:-1], row['messages'][-1]['content']),) for row in data]
    if any(max(len(ids) for ids, _ in row) > 640 for row in examples):
        raise ValueError('Unexpected example over 640 tokens')
    if args.max_steps:
        examples = examples[:args.batch * args.max_steps]
    lengths = [max(len(ids) for ids, _ in row) for row in examples]
    print(f'{args.stage}: {len(examples)} examples, token width {min(lengths)}–{max(lengths)}', flush=True)
    pad_id = tokenizer.pad_token_id
    if pad_id is None:
        pad_id = tokenizer.eos_token_id
    def score(indices):
        flat = list(itertools.chain.from_iterable(examples[i] for i in indices))
        scores, counts = response_logps(model, flat, pad_id)
        return scores.view(len(indices), -1), counts.view(len(indices), -1)
    reference = None
    if pref:
        model.eval()
        reference = torch.empty((len(examples), 2))
        with torch.no_grad():
            order = sorted(range(len(examples)), key=lengths.__getitem__)
            for idx, group in enumerate(chunks(order, args.microbatch)):
                reference[group], _ = score(group)
                if (idx+1) % 20 == 0:
                    print(f'reference {min((idx+1)*args.microbatch, len(examples))}/{len(examples)}', flush=True)
    model.train()
    params = [p for p in model.parameters() if p.requires_grad]
    lr = args.lr if args.lr is not None else (4e-5 if pref else 1.25e-4)
    optimizer = torch.optim.AdamW(params, lr=lr)
    epochs = 1 if pref else args.epochs
    total = math.ceil(len(examples) / args.batch) * epochs
    step = 0
    for epoch in range(epochs):
        order = list(range(len(examples)))
        rng.shuffle(order)
        for group in chunks(order, args.batch):
            group.sort(key=lengths.__getitem__)
            optimizer.zero_grad(set_to_none=True)
            sft_loss = dpo_loss = 0.0
            for micro in chunks(group, args.microbatch):
                scores, counts = score(micro)
                nll = -(scores[:,0] / counts[:,0]).sum() / len(group)
                if pref:
                    delta = scores - reference[micro]
                    if args.length_norm:
                        delta = delta / counts
                    margin = args.beta * (delta[:,0] - delta[:,1]) - args.length_alpha * (counts[:,0] - counts[:,1])
                    dpo = -F.logsigmoid(margin).sum() / len(group)
                    loss = dpo + args.chosen_weight * nll
                    dpo_loss += dpo.item()
                else:
                    loss = nll
                loss.backward()
                sft_loss += nll.item()
            torch.nn.utils.clip_grad_norm_(params, 1.0)
            step += 1
            optimizer.param_groups[0]['lr'] = lr * min(1.0, step/3)
            optimizer.step()
            if step == 1 or step % 5 == 0 or step == total:
                print(f'{args.stage} {step}/{total}: chosen NLL {sft_loss:.4f} DPO {dpo_loss:.4f}', flush=True)
            if args.max_steps is not None and step >= args.max_steps:
                break
        if args.max_steps is not None and step >= args.max_steps:
            break
    model.save_pretrained(args.output)

if __name__ == '__main__':
    main()
