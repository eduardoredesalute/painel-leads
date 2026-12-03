# Leads da Recepção

Site estático (HTML + JavaScript, sem etapa de build) ligado ao Supabase do projeto **FATURAMENTO CONVENIOS** (tabelas `leads_*`), no mesmo formato do Painel de Faturamento.

- `index.html`: telas e estilos.
- `app.js`: dados, login e regras de tela.
- `supabase/`: SQL do banco, na ordem em que foi aplicado.

## Abas

1. **Pacientes do dia** (aberta, sem login): a recepção escolhe a unidade (o navegador lembra; `?u=CENT` abre direto) e preenche Quem abordou, Status de venda, Realização futura e Observação. O banco só deixa ver e alterar os pacientes de **hoje** que passam nos parâmetros.
2. **Painel** (só admin): conversão por unidade no período.
3. **Estatísticas** (só admin): por motivo, bloco, unidade, evolução, quem abordou, especialidade e médico.
4. **Parâmetros** (só admin): unidades, grupos de convênio, convênios, especialidades, médicos e status da agenda que contam.

Só o admin sobe a listagem diária (botão "Subir listagem" na aba 1) e vê outros dias.
Admins são as contas do Supabase Auth (as mesmas do Faturamento) cujo e-mail está em `leads_usuarios` com `admin = true`.

## Publicação

A Vercel publica automaticamente cada push na branch `main`. Não há variáveis de ambiente: a chave do `app.js` é a chave pública (publishable) do Supabase, e quem controla o acesso são as regras (RLS) do banco.
