#pragma once
#include <stdint.h>
#include <stddef.h>
// Pointers from ifv_open are single-owner handles. Borrowed frame buffers
// expire on subsequent renders. No calls on a handle may overlap.
typedef struct IFVHandle IFVHandle;
IFVHandle *ifv_open(const void*,size_t,const void*,size_t,int32_t);
void ifv_close(IFVHandle*);
const uint8_t *ifv_json(IFVHandle*);
size_t ifv_json_len(IFVHandle*);
const uint8_t *ifv_error(void);
size_t ifv_error_len(void);
int32_t ifv_asset(IFVHandle*,size_t,uint32_t,uint32_t,const void*,size_t,uint32_t);
int32_t ifv_clone_asset(IFVHandle*,size_t,size_t);
size_t ifv_font(IFVHandle*,const void*,size_t,const void*,size_t);
int32_t ifv_outline(IFVHandle*,size_t,size_t,const float*,size_t);
int32_t ifv_visibility(IFVHandle*,const void*,size_t,int32_t);
int32_t ifv_hit(IFVHandle*,size_t,double,double);
const uint8_t *ifv_render(IFVHandle*,size_t,double,double,double,uint32_t,uint32_t);
